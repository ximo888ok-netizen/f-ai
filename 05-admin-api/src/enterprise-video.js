import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { requireFeature } from './merchant-features.js';
import { deliveryStatus } from './product-storyboard-assets.js';
import { lockStoryboardRender } from './product-storyboards.js';
import { keySchema } from './tasks.js';
import { digest, reviewStoryboard } from './enterprise-video-quality.js';
import { requireVideoMember } from './enterprise-video-worker.js';

export { dispatchVideoBatch } from './enterprise-video-worker.js';

const root = '/v1/media/product-video-batches';
const common = {tags:['Product video batches'],feature:'video.export'};
const params = object({id:uuid});
const input = object({storyboardId:uuid,revision:integer(1,2147483646),productId:uuid,sku:text(100)},['storyboardId','revision']);
const items = array(input,12,1);
const reviewToken = {type:'string',pattern:'^[0-9a-f]{64}$'};
const issue = object({code:text(80),shot:integer(0,24),blocking:bool});
const preflight = object({passed:bool,reviewToken,items:array(object({
  storyboardId:uuid,revision:integer(1,2147483646),passed:bool,issues:array(issue,256),
}),12,1)});
const timestamp = {type:'string',format:'date-time'};
const numberOfItems = integer(0,12);
const summary = {id:uuid,createdAt:timestamp,total:numberOfItems,completed:numberOfItems};
const batchList = object({items:array(object({...summary,failed:numberOfItems}),100)});
const states = ['queued','running','succeeded','failed','cancelled'];
const nullable = value => ({anyOf:[value,{type:'null'}]});
const output = object({ratio:choice('9:16','1:1','16:9'),width:integer(1,1920),height:integer(1,1920),
  assetId:uuid,downloadUrl:text(200)});
const batchDetail = object({...summary,counts:object(Object.fromEntries(states.map(state=>[state,numberOfItems]))),
  items:array(object({position:integer(1,12),storyboardId:uuid,revision:integer(1,2147483646),
    state:choice(...states),attempts:integer(0,3),errorCode:nullable(text(64)),nextRunAt:nullable(timestamp),
    updatedAt:timestamp,outputs:nullable(array(output,3,3))}),12,1)});
const active = "state IN ('queued','running')";
const owned = 'workspace_id=$1 AND account_id=$2';
const ownerOf = request => [request.context.workspaceId.toLowerCase(),request.context.accountId];
const keyOf = request => [...ownerOf(request),request.params.id];
const changed = () => new ApiError(409,'VIDEO_REVIEW_CHANGED','预检信息已改变，请重新核对商品和镜头。');

function normalize(items) {
  const seen = new Set();
  return items.map(({storyboardId,revision,productId,sku}) => {
    const id = storyboardId.toLowerCase();
    if (seen.has(id)) throw invalid('同一批次中不能重复添加同一分镜。');
    seen.add(id);
    if ((productId!==undefined)!==(sku!==undefined) || sku?.trim()==='') throw invalid('商品编号和 SKU 必须同时填写。');
    return {storyboardId:id,revision,productId:productId?.toLowerCase() ?? null,sku:sku?.trim() ?? null};
  });
}

async function review(db,owner,items) {
  const reviews = [];
  for (const item of items) reviews.push(await reviewStoryboard(db,owner,item));
  const report = {passed:reviews.every(r=>r.report.passed),reviewToken:digest(reviews.map(r=>r.hash)),items:reviews.map(r=>r.report)};
  return {reviews,report};
}

async function detail(db,key) {
  const batch = await row(db,`SELECT id,created_at AS "createdAt" FROM product_video_batches WHERE ${owned} AND id=$3`,key);
  if (!batch) throw notFound('视频批次');
  const entries = await rows(db,`SELECT position,storyboard_id AS "storyboardId",revision,state,attempts,error_code AS "errorCode",
    CASE WHEN state='queued' THEN available_at END AS "nextRunAt",updated_at AS "updatedAt",outputs
    FROM product_video_batch_items WHERE ${owned} AND batch_id=$3 ORDER BY position`,key);
  const counts = {queued:0,running:0,succeeded:0,failed:0,cancelled:0};
  for (const item of entries) {
    counts[item.state]++;
    if (item.outputs && !(await deliveryStatus(db,key,item)).ready) {
      item.outputs = null;
      item.errorCode = 'VIDEO_DELIVERY_UNAVAILABLE';
    }
  }
  const completed = entries.length-counts.running-counts.queued;
  return {...batch,counts,completed,total:entries.length,items:entries};
}

async function submit(db,request,renderer) {
  const owner = ownerOf(request);
  const {idempotencyKey,reviewToken} = request.body;
  const items = normalize(request.body.items);
  const hash = digest({items,reviewToken});
  return db.transaction(async tx => {
    // Serialize quota and idempotency decisions per owner, including first submits.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['video-batches:'+owner.join(':')]);
    await requireFeature(tx,request.context,'video','video.export',true);
    const existing = await row(tx,`SELECT id,request_hash FROM product_video_batches WHERE ${owned} AND idempotency_key=$3`,
      [...owner,idempotencyKey]);
    if (existing) {
      if (existing.request_hash!==hash) throw new ApiError(409,'VIDEO_BATCH_KEY_REUSED','此请求编号已用于不同的视频批次。');
      return {id:existing.id,created:false};
    }
    if (!renderer?.productStoryboard) throw new ApiError(503,'VIDEO_EXPORT_UNAVAILABLE','当前部署未配置视频合成。');
    const pending = await row(tx,`SELECT count(*)::int AS count FROM product_video_batch_items WHERE ${owned} AND ${active}`,owner);
    if (pending.count+items.length>36) throw new ApiError(429,'VIDEO_BATCH_LIMIT','当前账号待合成任务过多，请稍后提交。');
    for (const {storyboardId} of items) await lockStoryboardRender(tx,[...owner,storyboardId]);
    const {reviews,report} = await review(tx,owner,items);
    if (!report.passed) throw new ApiError(422,'VIDEO_PREFLIGHT_FAILED','批次中仍有未通过预检的分镜，请修正后重新预检。');
    if (report.reviewToken!==reviewToken) throw changed();
    const id = randomUUID();
    await tx.query(`INSERT INTO product_video_batches(workspace_id,account_id,id,idempotency_key,request_hash)
      VALUES ($1,$2,$3,$4,$5)`,[...owner,id,idempotencyKey,hash]);
    for (const [index,item] of items.entries()) {
      const inserted = await row(tx,`INSERT INTO product_video_batch_items(workspace_id,account_id,batch_id,position,
        storyboard_id,revision,product_id,sku,review_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT DO NOTHING RETURNING position`,
      [...owner,id,index+1,item.storyboardId,item.revision,item.productId,item.sku,reviews[index].hash]);
      if (!inserted) throw new ApiError(409,'VIDEO_ALREADY_QUEUED','该分镜版本已经在合成队列中。');
    }
    await auditWorkspaceResource(tx,request,'video.batch-enqueued',id,{count:items.length});
    return {id,created:true};
  });
}

export function registerEnterpriseVideo(app,db,videoDelivery,identityDb=db) {
  const authorize = request => requireVideoMember(identityDb,ownerOf(request));
  route(app,'POST',root+'/preflight',{...common,body:object({items}),accountRateLimit:20,
    summary:'Check product facts, clip references and timing before enqueuing immutable storyboard revisions',
    response:{200:preflight}},async request=>{
    await authorize(request);
    return (await review(db,ownerOf(request),normalize(request.body.items))).report;
  });
  route(app,'POST',root,{...common,body:object({items,reviewToken,idempotencyKey:keySchema}),accountRateLimit:10,
    response:{200:batchDetail,202:batchDetail},
    summary:'Queue a reviewed batch for local three-format export without new supplier calls'},async (request,reply)=>{
    await authorize(request);
    const {id,created} = await submit(db,request,videoDelivery);
    reply.code(created?202:200);
    return detail(db,[...ownerOf(request),id]);
  });
  route(app,'GET',root,{...common,querystring:page,response:{200:batchList},summary:'List owned video production batches'},async request=>{
    await authorize(request);
    return {items:await rows(db,`SELECT b.id,b.created_at AS "createdAt",count(*)::int AS total,
      count(*) FILTER (WHERE i.state IN ('failed','cancelled','succeeded'))::int AS completed,
      count(*) FILTER (WHERE i.state='failed')::int AS failed
      FROM product_video_batches b JOIN product_video_batch_items i
        ON (i.workspace_id,i.account_id,i.batch_id)=(b.workspace_id,b.account_id,b.id)
      WHERE b.workspace_id=$1 AND b.account_id=$2 GROUP BY b.id,b.created_at ORDER BY b.created_at DESC,b.id
      LIMIT $3 OFFSET $4`,[...ownerOf(request),...paginate(request.query)])};
  });
  route(app,'GET',root+'/:id',{...common,params,response:{200:batchDetail},summary:'Read per-item progress and still authorized download links'},async request=>{
    await authorize(request);
    return detail(db,keyOf(request));
  });
  route(app,'POST',root+'/:id/cancel',{...common,params,response:{200:batchDetail},summary:'Cancel unfinished exports and fence live workers'},async request=>{
    await authorize(request);
    const key = keyOf(request);
    await db.transaction(async tx=>{
      const result = await rows(tx,`UPDATE product_video_batch_items SET state='cancelled',updated_at=now(),
        lease_id=NULL,lease_until=NULL,error_code=NULL WHERE ${owned} AND batch_id=$3 AND ${active} RETURNING position`,key);
      if (result.length) await auditWorkspaceResource(tx,request,'video.batch-cancelled',key[2],{count:result.length});
    });
    return detail(db,key);
  });
}
