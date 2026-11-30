import { row, rows } from './db.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { builtinScenes, vocRules } from './customer-scenes-data.js';
import { customerPolicy, decisionFields, qualityChecks, readSceneDecision, riskFailed, scenesFor, thresholdFor, trainingSample } from './customer-scenes.js';
import { fold } from './sales-content-rules.js';

const root='/v1/customer-service';
const tags=['Customer service scenes'];
const feature='customer-service.answer';
const idParams=object({id:uuid});
const messageId={type:'string',pattern:'^[1-9][0-9]{0,17}$'};
const textKey={type:'string',pattern:'^[a-z][a-z0-9_-]{0,63}$'};
const revision=integer(0,2147483646);
const risk=choice('low','mid','high');
const cardInput=object({version:revision,label:text(100),keywords:array(text(80),30,1),answer:text(2000),
  variants:array(text(2000),4),mode:choice('auto','suggest'),risk,skillGroup:textKey,needLight:bool,enabled:bool,
  productId:{anyOf:[uuid,{type:'null'}]}},['version','label','keywords','answer','mode','risk','skillGroup']);
const thresholdSchema={type:'number',minimum:0,maximum:1};
const changed=()=>new ApiError(409,'SCENE_CHANGED','场景卡已更新，请重新加载再保存。');

function trimmed(value) {
  if (!value.trim()) throw invalid('Text cannot be blank');
  return value.trim();
}

function canOperate(current,context) {
  return current.operatorId===context.accountId ||
    (!current.operatorId && context.role!=='member' && (current.accountId===context.accountId || context.kind==='enterprise'));
}

async function saveCard(db,workspaceId,intent,version,card) {
  const data=JSON.stringify(card);
  const builtin=Boolean(builtinScenes.has(intent));
  if (!version && builtin) throw changed();
  const saved=await row(db,`INSERT INTO workspace_service_scenes(workspace_id,intent,version,card)
    SELECT $1,$2,$3::int+1,$4::jsonb WHERE $3::int=$5::int OR EXISTS (
      SELECT 1 FROM workspace_service_scenes WHERE workspace_id=$1 AND intent=$2 AND version=$3)
    ON CONFLICT(workspace_id,intent) DO UPDATE SET version=workspace_service_scenes.version+1,card=EXCLUDED.card
    WHERE workspace_service_scenes.version=$3 RETURNING version`,[workspaceId,intent,version,data,builtin?1:0]);
  if (!saved) throw changed();
  return {...card,intent,version:saved.version};
}

const sampleFields=`id,message_id::text AS "messageId",scene_id AS "sceneId",scene_version AS "sceneVersion",
  buyer_text AS "buyerText",bot_answer AS "botAnswer",human_answer AS "humanAnswer",reason,status,
  review_version AS "reviewVersion",created_at AS "createdAt"`;

export function registerCustomerSceneRoutes(app,db,conversation) {
  route(app,'GET',root+'/scenes',{tags,feature,summary:'List workspace scene cards and automation threshold'},async ({context})=>({
    items:[...(await scenesFor(db,context.workspaceId)).values()],
    autoReplyThreshold:(await thresholdFor(db,context.workspaceId)).threshold,
  }));
  route(app,'PUT',root+'/scenes/:intent',{tags,feature,manager:true,params:object({intent:textKey}),body:cardInput,
    summary:'Create or revise a scene card, optionally scoped to an exact product'},async ({body,context,params})=>{
    const {version,...input}=body;
    const {workspaceId}=context;
    const {productId=null}=input;
    if (productId && !(await row(db,'SELECT id FROM studio_products WHERE workspace_id=$1 AND id=$2',[workspaceId,productId]))) {
      throw notFound('Product');
    }
    const original=builtinScenes.get(params.intent);
    const keywords=[...new Set(input.keywords.map(trimmed))];
    if (keywords.some(keyword=>!/[\p{L}\p{N}]/u.test(fold(keyword)))) throw invalid('Keywords must contain letters or numbers');
    const saved=await saveCard(db,workspaceId,params.intent,version,{
      ...input,productId,keywords,label:trimmed(input.label),answer:trimmed(input.answer),
      variants:(input.variants ?? []).map(trimmed),safe:original?.safe ?? false,
      exact:original?.exact ?? false,needLight:input.needLight ?? false,enabled:input.enabled ?? true,
    });
    return saved;
  });
  route(app,'PUT',root+'/scenes-policy',{tags,feature,manager:true,summary:'Update the workspace auto-reply confidence threshold',
    body:object({autoReplyThreshold:thresholdSchema})},async ({body,context})=>{
    const stored=await row(db,`INSERT INTO workspace_content_preferences(workspace_id,auto_reply_threshold)
      VALUES($1,$2) ON CONFLICT(workspace_id) DO UPDATE SET auto_reply_threshold=EXCLUDED.auto_reply_threshold
      RETURNING auto_reply_threshold::float AS "autoReplyThreshold"`,[context.workspaceId,body.autoReplyThreshold]);
    return stored;
  });
  route(app,'POST',root+'/conversations/:id/scene-state',{tags,feature,params:idParams,
    body:object({action:choice('resume','close')}),summary:'Resume scene automation or close a local conversation'},
  request=>db.transaction(async tx=>{
    const {context,params,body}=request;
    const current=await conversation(tx,context,params.id,true);
    if (!canOperate(current,context)) throw new ApiError(403,'FORBIDDEN','Only the conversation operator may change its routing state');
    if (current.routingMode!=='scenes') throw invalid('This conversation uses knowledge routing');
    if (current.closedAt && body.action==='resume') throw new ApiError(409,'SERVICE_CLOSED','This conversation is closed');
    if (body.action==='close') {
      await tx.query(`UPDATE service_conversations SET closed_at=COALESCE(closed_at,now()),updated_at=now()
        WHERE workspace_id=$1 AND id=$2`,[context.workspaceId,current.id]);
    } else {
      await tx.query(`UPDATE service_conversations SET state='assistant',updated_at=now() WHERE workspace_id=$1 AND id=$2`,
        [context.workspaceId,current.id]);
    }
    return conversation(tx,context,current.id);
  }));
  route(app,'GET',root+'/conversations/:id/scene-decisions',{tags,feature,params:idParams,querystring:page,
    summary:'Read scoped routing decisions and their complete quality results'},async ({context,params,query})=>{
    const current=await conversation(db,context,params.id);
    const items=await rows(db,`SELECT ${decisionFields} FROM service_scene_decisions WHERE workspace_id=$1 AND conversation_id=$2
      ORDER BY message_id DESC LIMIT $3 OFFSET $4`,[context.workspaceId,params.id,...paginate(query)]);
    return {items:canOperate(current,context)?items:items.map(value=>({...value,candidates:[],quality:[]}))};
  });
  route(app,'POST',root+'/conversations/:id/scene-decisions/:messageId/feedback',{tags,feature,
    params:object({id:uuid,messageId}),summary:'Withdraw an automated reply or record a corrected candidate',
    body:object({reason:choice('withdraw','edit'),correctedAnswer:text(2000)},['reason'])},request=>db.transaction(async tx=>{
    const {context,params,body}=request;
    const current=await conversation(tx,context,params.id,true);
    if (!canOperate(current,context)) throw new ApiError(403,'FORBIDDEN','Only the conversation operator may send training feedback');
    const decision=await readSceneDecision(tx,context.workspaceId,current.id,params.messageId);
    if (!decision?.sceneId || !decision.replyId && !decision.candidates.length) throw notFound('Reply or suggestion');
    const corrected=body.correctedAnswer && trimmed(body.correctedAnswer);
    if (body.reason==='edit' && !corrected) throw invalid('Enter the corrected reply');
    const [created,assistant]=await Promise.all([
      row(tx,'SELECT content FROM service_messages WHERE workspace_id=$1 AND conversation_id=$2 AND id=$3',
        [context.workspaceId,current.id,params.messageId]),
      decision.replyId?row(tx,'SELECT content FROM service_messages WHERE workspace_id=$1 AND conversation_id=$2 AND id=$3',
        [context.workspaceId,current.id,decision.replyId]):null,
    ]);
    if (!assistant && body.reason==='withdraw') throw invalid('Only a sent automated reply can be withdrawn');
    if (body.reason==='withdraw') await tx.query(`UPDATE service_scene_decisions SET withdrawn_at=COALESCE(withdrawn_at,now())
      WHERE workspace_id=$1 AND message_id=$2`,[context.workspaceId,params.messageId]);
    return trainingSample(tx,context,decision,created.content,assistant?.content ?? decision.candidates[0],corrected,body.reason);
  }));
  route(app,'GET',root+'/training-samples',{tags,feature,manager:true,querystring:object({...page.properties,
    status:choice('pending','approved','rejected')},[]),summary:'List redacted scenarios awaiting human review'},async ({context,query})=>({
    items:await rows(db,`SELECT ${sampleFields} FROM service_training_samples
      WHERE workspace_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC,id LIMIT $3 OFFSET $4`,
    [context.workspaceId,query.status ?? null,...paginate(query)]),
  }));
  route(app,'POST',root+'/training-samples/:id/review',{tags,feature,manager:true,params:idParams,
    summary:'Approve an improved scene answer or reject a training sample',
    body:object({decision:choice('approved','rejected'),answer:text(2000),sceneVersion:revision},['decision'])},
  request=>db.transaction(async tx=>{
    const {context,params,body}=request;
    const {workspaceId}=context;
    const sample=await row(tx,`SELECT ${sampleFields} FROM service_training_samples WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
      [workspaceId,params.id]);
    if (!sample) throw notFound('Training sample');
    if (sample.status!=='pending') {
      if (sample.status===body.decision) return sample;
      throw new ApiError(409,'SAMPLE_REVIEWED','This sample has already been reviewed');
    }
    let version=null;
    if (body.decision==='approved') {
      const card=(await scenesFor(tx,workspaceId)).get(sample.sceneId);
      if (!card) throw notFound('Scene');
      if (body.sceneVersion!==card.version) throw changed();
      const answer=trimmed(body.answer ?? sample.humanAnswer);
      const {brands}=await thresholdFor(tx,workspaceId);
      if (riskFailed(qualityChecks(answer,brands))) throw invalid('The revised answer failed a high-risk quality check');
      const {version:oldVersion,intent,...editable}=card;
      const updated=await saveCard(tx,workspaceId,intent,oldVersion,{...editable,answer});
      version=updated.version;
    }
    return row(tx,`UPDATE service_training_samples SET status=$3,review_version=$4
      WHERE workspace_id=$1 AND id=$2 RETURNING ${sampleFields}`,[workspaceId,params.id,body.decision,version]);
  }));
  route(app,'GET',root+'/voc',{tags,feature,summary:'Read product or category concerns and compare complete weeks',
    querystring:object({productId:uuid,categoryId:uuid,minHits:integer(1,1000000),limit:integer(1,100)},[])},
  async ({context,query})=>{
    const items=await rows(db,`WITH timeline AS (SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today)
      SELECT v.tag,sum(v.hits)::int AS hits,
        COALESCE(sum(v.hits) FILTER(WHERE v.day>=timeline.today-$5::int AND v.day<timeline.today),0)::int AS recent,
        COALESCE(sum(v.hits) FILTER(WHERE v.day>=timeline.today-($5::int*2) AND v.day<timeline.today-$5::int),0)::int AS previous
      FROM service_voc_daily v JOIN studio_products p ON p.workspace_id=v.workspace_id AND p.id=v.product_id
      CROSS JOIN timeline WHERE v.workspace_id=$1 AND ($2::uuid IS NULL OR v.product_id=$2)
        AND ($3::uuid IS NULL OR p.category_id=$3)
      GROUP BY v.tag HAVING sum(v.hits)>=$4 ORDER BY hits DESC,v.tag LIMIT $6`,[context.workspaceId,query.productId ?? null,
      query.categoryId ?? null,query.minHits ?? 1,customerPolicy.trendDays,query.limit ?? 30]);
    return {items:items.map(value=>({...value,group:vocRules.find(([,tag])=>tag===value.tag)?.[0] ?? '其他'})),
      trendDays:customerPolicy.trendDays};
  });
  route(app,'GET',root+'/quality',{tags,feature,manager:true,summary:'Count fully assessed assistant replies and quality holds'},async ({context})=>{
    return row(db,`SELECT count(*) FILTER(WHERE d.reply_id IS NOT NULL)::int AS "checkedReplies",
      count(*) FILTER(WHERE d.reason='quality_hold')::int AS "qualityHolds",
      (SELECT count(*)::int FROM service_messages m WHERE m.workspace_id=$1 AND m.sender='assistant'
        AND m.created_at>=(SELECT applied_at FROM migrations WHERE name='037_sales_content_loop.sql')) AS "assistantReplies"
      FROM service_scene_decisions d WHERE d.workspace_id=$1`,[context.workspaceId]);
  });
}
