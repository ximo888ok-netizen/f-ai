import { createHash } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { requireFeature } from './merchant-features.js';
import { modelIdSchema } from './models.js';
import { keySchema, stableJson, submitInTransaction } from './tasks.js';
import { briefSpec, checkStoryboard, localStoryboard, modelMessages, modelStoryboard, normalizeInput,
  normalizeStoryboard, productSpec, promptsSpec, ratios, storyboardSpec } from './product-storyboard-contract.js';
import { checkAssets, deliveryStatus, resolveImages, storeOutputs } from './product-storyboard-assets.js';

const root='/v1/media/product-storyboards';
const tags=['Product video storyboards'];
const feature='video.storyboard';
const params=object({id:uuid});
const revision=integer(1,2147483646);
const owned='workspace_id=$1 AND account_id=$2 AND id=$3';
const summaryFields='id,title,revision,updated_at AS "updatedAt"';
const allFields=summaryFields+',storyboard,delivery';
const keyOf=request=>[request.context.workspaceId.toLowerCase(),request.context.accountId,request.params.id?.toLowerCase()];
const changed=()=>new ApiError(409,'STORYBOARD_CHANGED','分镜版本已更新，请重新读取后再操作。');

const checks=array(object({id:text(80),label:text(80),detail:text(240),passed:bool}),8,8);
const summary=object({id:uuid,title:text(120),revision,updatedAt:{type:'string',format:'date-time'}});
const output=object({ratio:ratios,width:integer(1,1920),height:integer(1,1920),assetId:uuid,downloadUrl:text(200)});
const deliverySpec=object({id:uuid,revision,outputs:array(output,3,3),meta:{type:'object',additionalProperties:true}});
const recordSpec=object({...summary.properties,storyboard:storyboardSpec,checks,delivery:{anyOf:[deliverySpec,{type:'null'}]}});
const generateSpec=object({product:productSpec,brief:briefSpec,prompts:promptsSpec,mode:choice('auto','local'),
  modelId:modelIdSchema,idempotencyKey:keySchema,taskId:uuid},['product','brief','idempotencyKey']);
const generationSpec=object({storyboard:storyboardSpec,checks,taskId:uuid,generation:object({
  source:choice('model','local'),reason:text(400),modelId:text(200)},['source','reason'])},['storyboard','checks','generation']);

export async function readBoard(db,key,lock=false) {
  const saved=await row(db,`SELECT ${allFields} FROM product_video_storyboards WHERE ${owned}${lock?' FOR UPDATE':''}`,key);
  if (!saved) throw notFound('商品分镜');
  return saved;
}

export async function lockStoryboardRender(tx,key) {
  const lock=await row(tx,'SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',['product-storyboard:'+key.join(':')]);
  if (!lock.acquired) throw new ApiError(409,'STORYBOARD_RENDERING','该分镜正在合成，请稍后查看交付。');
}

// Both synchronous and queued exports use this commit path. Never publish a stale
// revision, unauthorized source, or partial set of three placements.
export async function publishStoryboard(tx,key,context,saved,rendered) {
  await requireFeature(tx,context,'video','video.export',true);
  const current=await readBoard(tx,key,true);
  const {revision}=saved;
  if (current.revision!==revision) throw changed();
  const {product,shots}=current.storyboard;
  const sourceIds=await checkAssets(tx,key,product,shots,{lock:true});
  const status=current.delivery && await deliveryStatus(tx,key,current.delivery);
  if (status?.blocked) throw notFound('可用的交付素材');
  if (status?.ready) return current.delivery;
  const retained=current.delivery?.outputs.filter(file=>status.available.has(file.assetId));
  const outputs=await storeOutputs(tx,key,current,rendered,sourceIds,retained);
  const meta={...rendered.meta,storyboardId:current.id,revision,schema:current.storyboard.schema,
    product:{title:product.title,category:product.category,price:product.price,points:product.points,specs:product.specs,cta:product.cta},
    brief:current.storyboard.brief,export_matrix:current.storyboard.export_matrix,storyboardChecks:checkStoryboard(current.storyboard),outputs};
  const delivery={id:current.id,revision,outputs,meta};
  await tx.query(`UPDATE product_video_storyboards SET delivery=$4::jsonb WHERE ${owned}`,[...key,JSON.stringify(delivery)]);
  return delivery;
}

async function checkedInput(db,key,input,lock=false) {
  const {product,brief}=normalizeInput(input.product,input.brief);
  await resolveImages(db,key,product);
  const board=normalizeStoryboard(input,product,brief);
  await checkAssets(db,key,product,board.shots,{lock});
  return board;
}

const describe=saved=>({...saved,checks:checkStoryboard(saved.storyboard)});
const result=(storyboard,source,reason,modelId,taskId)=>({
  storyboard,checks:checkStoryboard(storyboard),generation:{source,reason,...(modelId?{modelId}:{})},...(taskId?{taskId}:{}),
});

const fallbackReasons={
  CAPABILITY_UNAVAILABLE:'未配置可用的文本模型，已使用本地分镜规则。',
  DEFAULT_MODEL_UNAVAILABLE:'默认文本模型暂不可用，已使用本地分镜规则。',
  MODEL_NOT_SUPPORTED:'所选模型暂不支持文本规划，已使用本地分镜规则。',
  INSUFFICIENT_CREDITS:'可用积分不足，已使用本地分镜规则。',
};

async function generate(db,providers,shops,request,reply) {
  const {workspaceId,accountId}=request.context;
  const key=[workspaceId,accountId];
  const input=request.body;
  const {product,brief}=normalizeInput(input.product,input.brief);
  await resolveImages(db,key,product);
  await checkAssets(db,key,product);
  const board=localStoryboard(product,brief,input.prompts);
  if (input.mode==='local') {
    if (input.taskId) throw invalid('本地规则生成不接收模型任务标识。');
    return result(board,'local','已按商品资料和制作意图使用本地分镜规则。');
  }
  const messages=modelMessages(board);
  const idempotencyKey='storyboard:'+createHash('sha256').update(input.idempotencyKey).digest('hex');
  let task;
  if (input.taskId) {
    task=await row(db,`SELECT id,state,result,input,error_code AS "errorCode",created_at AS "createdAt",
      CASE WHEN provider_id LIKE 'model:%' THEN substr(provider_id,7) END AS "modelId"
      FROM tasks WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND idempotency_key=$4 AND capability_id='model.chat'`,
      [...key,input.taskId,idempotencyKey]);
    if (!task) throw notFound('商品分镜生成任务');
    if (stableJson(task.input.parameters.messages)!==stableJson(messages) || (input.modelId && task.modelId!==input.modelId)) {
      throw new ApiError(409,'STORYBOARD_INPUT_CHANGED','生成期间输入已修改，请从当前意图重新生成。');
    }
  } else {
    try {
      ({task}=await db.transaction(async tx=>{
        const submitted=await submitInTransaction(tx,providers,shops,request.context,{
          capabilityId:'model.chat',mode:'workflow',modelId:input.modelId,idempotencyKey,parameters:{messages},
        });
        await requireFeature(tx,request.context,'video',feature,true);
        await checkAssets(tx,key,product,[],{lock:true});
        return submitted;
      }));
    } catch(error) {
      if (Object.hasOwn(fallbackReasons,error.code)) return result(board,'local',fallbackReasons[error.code]);
      if (['PLUGIN_DISABLED','FEATURE_NOT_AVAILABLE'].includes(error.code)) {
        await requireFeature(db,request.context,'video',feature);
        return result(board,'local','当前账号未启用文本模型规划，已使用本地分镜规则。');
      }
      throw error;
    }
  }
  board.created=new Date(task.createdAt).toISOString();
  if (['queued','running'].includes(task.state)) {
    reply.code(202);
    return result(board,'local','模型任务处理中，当前显示本地分镜草稿。',undefined,task.id);
  }
  if (task.state==='succeeded') {
    const modeled=modelStoryboard(board,task.result);
    if (modeled) return result(modeled,'model','已使用配置的文本模型生成逐镜头提示词。',task.modelId ?? task.result?.modelId);
    return result(board,'local','模型响应不符合分镜结构，已使用本地分镜规则。');
  }
  const status=task.state==='cancelled' ? '任务已取消' : '任务未成功'+(task.errorCode?'（'+task.errorCode+'）':'');
  return result(board,'local','文本模型'+status+'，已使用本地分镜规则。');
}

export function registerProductStoryboards(app,db,providers,shops,renderer) {
  route(app,'POST',root+'/generate',{tags,feature,body:generateSpec,accountRateLimit:30,
    summary:'Generate a local storyboard or submit and resolve a configured text-model task',
    response:{200:generationSpec,202:generationSpec}},(request,reply)=>generate(db,providers,shops,request,reply));

  route(app,'POST',root+'/check',{tags,feature,body:object({storyboard:storyboardSpec}),summary:'Check eight storyboard quality rules',
    response:{200:object({checks,storyboard:storyboardSpec})}},async request=>{
    const board=await checkedInput(db,keyOf(request),request.body.storyboard);
    return {checks:checkStoryboard(board),storyboard:board};
  });

  route(app,'GET',root,{tags,feature,querystring:page,summary:'List owned product video storyboards',
    response:{200:object({items:array(summary,100)})}},async request=>({
    items:await rows(db,`SELECT ${summaryFields} FROM product_video_storyboards WHERE workspace_id=$1 AND account_id=$2
      ORDER BY updated_at DESC,id LIMIT $3 OFFSET $4`,[request.context.workspaceId,request.context.accountId,...paginate(request.query)]),
  }));

  route(app,'GET',root+'/:id',{tags,feature,params,summary:'Read an owned storyboard and the latest delivery',response:{200:recordSpec}},
    async request=>{
      const key=keyOf(request);
      const saved=await readBoard(db,key);
      if (saved.delivery) {
        // A draft stays editable when the user removes a source. Hide its cached delivery until the source is available.
        try {
          await checkAssets(db,key,saved.storyboard.product,saved.storyboard.shots);
          if (!(await deliveryStatus(db,key,saved.delivery)).ready) saved.delivery=null;
        } catch(error) {
          if (error.code!=='NOT_FOUND') throw error;
          saved.delivery=null;
        }
      }
      return describe(saved);
    });

  route(app,'PUT',root+'/:id',{tags,feature,params,body:object({revision:integer(0,2147483646),storyboard:storyboardSpec}),
    summary:'Save edited product storyboard with optimistic revision checking',response:{200:recordSpec}},async request=>{
    const key=keyOf(request);
    const {revision,storyboard}=request.body;
    return db.transaction(async tx=>{
      await requireFeature(tx,request.context,'video',feature,true);
      const board=await checkedInput(tx,key,storyboard,true);
      const values=[...key,board.product.title,JSON.stringify(board)];
      const saved=revision===0 ? await row(tx,`INSERT INTO product_video_storyboards(workspace_id,account_id,id,title,storyboard)
        VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT DO NOTHING RETURNING ${allFields}`,values)
        : await row(tx,`UPDATE product_video_storyboards SET title=$4,storyboard=$5::jsonb,revision=revision+1,delivery=NULL,updated_at=now()
          WHERE ${owned} AND revision=$6 AND storyboard IS DISTINCT FROM $5::jsonb RETURNING ${allFields}`,[...values,revision]);
      if (saved) return describe(saved);
      const current=await readBoard(tx,key);
      if ([revision,revision+1].includes(current.revision) && stableJson(current.storyboard)===stableJson(board)) {
        if (current.delivery && !(await deliveryStatus(tx,key,current.delivery)).ready) current.delivery=null;
        return describe(current);
      }
      throw changed();
    });
  });

  route(app,'POST',root+'/:id/export',{tags,feature:'video.export',params,body:object({revision}),accountRateLimit:10,
    summary:'Render and archive all three MP4 placements and a delivery manifest',response:{200:deliverySpec}},async request=>{
    const key=keyOf(request);
    const {revision}=request.body;
    return db.transaction(async tx=>{
      await lockStoryboardRender(tx,key);
      const saved=await readBoard(tx,key);
      if (saved.revision!==revision) throw changed();
      const {product,shots}=saved.storyboard;
      if (saved.delivery) {
        await checkAssets(tx,key,product,shots);
        const status=await deliveryStatus(tx,key,saved.delivery);
        if (status.blocked) throw notFound('可用的交付素材');
        if (status.ready) return saved.delivery;
      }
      const queued=await row(tx,`SELECT 1 FROM product_video_batch_items WHERE workspace_id=$1 AND account_id=$2
        AND storyboard_id=$3 AND revision=$4 AND state IN ('queued','running')`,[...key,revision]);
      if (queued) throw new ApiError(409,'STORYBOARD_RENDERING','该分镜已在批量合成队列中。');
      if (!renderer?.productStoryboard) throw new ApiError(503,'VIDEO_EXPORT_UNAVAILABLE','当前部署没有配置视频合成。');
      const frames=await checkAssets(tx,key,product,shots,{withBytes:true});
      const rendered=await renderer.productStoryboard({shots:frames,product});
      return publishStoryboard(tx,key,request.context,saved,rendered);
    });
  });
}
