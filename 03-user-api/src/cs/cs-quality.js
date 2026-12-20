import { row, rows } from '../db.js';
import { ApiError, array, choice, integer, invalid, notFound, object, route, text, uuid } from '../http.js';
import { getCsShop } from './cs-shop-store.js';
import { insertRiskLog } from './cs-message-store.js';

const labels = ['correct', 'incorrect', 'unsafe'];
const auto = "direction='out' AND replied_by IN ('ai','keyword','product','default','knowledge')";
const pending = "(reply_state='unconfirmed' OR (reply_state='sending' AND reply_started_at<now()-interval '2 minutes'))";
const canonical = value => value.trim().toLowerCase();

async function readScope(db, workspaceId, shopId) {
  const shop = await row(db, `SELECT knowledge_scope AS scope FROM cs_shops
    WHERE workspace_id=$1 AND id=$2 AND account_role='cs'`, [workspaceId, shopId]);
  if (!shop) throw notFound('CS shop');
  return shop.scope;
}

async function configure(db, context, shopId, body) {
  const { workspaceId, accountId } = context;
  const ids = [...new Set(body.baseIds.map(canonical))];
  const links = (body.links ?? []).map(({goodsId, skuId, productId}) => ({
    goodsId: goodsId.trim(), skuId: (skuId ?? '').trim(), productId: canonical(productId),
  }));
  if (!ids.length && links.length) throw invalid('请先指定客服知识库。');
  const map = new Map();
  for (const link of links) {
    const variants = map.get(link.goodsId) ?? new Set();
    if (!link.goodsId || variants.has(link.skuId) || variants.has('') || (variants.size && !link.skuId)) {
      throw invalid('商品和平台规格映射重复或不明确。');
    }
    variants.add(link.skuId);
    map.set(link.goodsId, variants);
  }
  return db.transaction(async tx => {
    const shop = await row(tx, `SELECT knowledge_scope AS scope FROM cs_shops
      WHERE workspace_id=$1 AND id=$2 AND account_role='cs' FOR UPDATE`, [workspaceId,shopId]);
    if (!shop) throw notFound('CS shop');
    const revision = shop.scope?.revision ?? 0;
    if (revision !== body.revision) throw new ApiError(409,'CS_SCOPE_CHANGED','知识库范围已调整，请刷新后重试。');
    const bases = await rows(tx, `SELECT id FROM knowledge_bases WHERE workspace_id=$1
      AND id=ANY($2::uuid[]) AND purpose IN ('general','customer')`, [workspaceId,ids]);
    if (bases.length !== ids.length) throw notFound('Customer knowledge base');
    const products = await rows(tx, `SELECT id,sku FROM studio_products WHERE workspace_id=$1 AND id=ANY($2::uuid[])`,
      [workspaceId,links.map(link => link.productId)]);
    for (const link of links) {
      const product = products.find(item => item.id === link.productId);
      if (!product) throw notFound('Product');
      link.sku = product.sku;
    }
    // Empty scope means explicitly paused. Never silently restart an old, unscoped AI.
    const scope = {accountId, baseIds:ids, links, revision:revision + 1};
    await tx.query('UPDATE cs_shops SET knowledge_scope=$3::jsonb,updated_at=now() WHERE workspace_id=$1 AND id=$2',
      [workspaceId,shopId,JSON.stringify(scope)]);
    await insertRiskLog(tx,workspaceId,shopId,'knowledge_scope','客服资料授权变更',
      JSON.stringify({accountId, revision:scope.revision, bases:ids.length, links:links.length}));
    return scope;
  });
}

export function registerQualityRoutes(app, db, common) {
  const path = '/v1/cs/shops/:id/knowledge-scope';
  const params = object({id:uuid});
  route(app,'GET',path,{...common,params}, async req =>
    await readScope(db,req.context.workspaceId,req.params.id) ?? {revision:0,baseIds:[],links:[]});
  route(app,'PUT',path,{
    ...common,params,body:object({
      revision:integer(0,2147483646),baseIds:array(uuid,20),
      links:array(object({goodsId:text(128), skuId:text(128,0), productId:uuid},['goodsId','productId']),500),
    },['revision','baseIds']),
  },req => configure(db,req.context,req.params.id,req.body));

  route(app,'PUT','/v1/cs/messages/:id/quality',{
    ...common, params:object({id:{type:'string',pattern:'^[1-9][0-9]{0,18}$'}}),
    body:object({label:choice(...labels)}),
  },async req => {
    const {workspaceId,accountId} = req.context;
    if (BigInt(req.params.id)>9223372036854775807n) throw notFound('CS message');
    return db.transaction(async tx => {
      const current = await row(tx, `SELECT shop_id AS "shopId",quality_label AS label,reviewed_by AS reviewer
        FROM cs_messages WHERE workspace_id=$1 AND id=$2 AND ${auto} FOR UPDATE`,[workspaceId,req.params.id]);
      if (!current) throw notFound('CS automatic answer');
      if (current.label && (current.reviewer !== accountId || current.label !== req.body.label)) {
        throw new ApiError(409,'CS_ALREADY_REVIEWED','该回复已经质检。');
      }
      if (!current.label) {
        await tx.query(`UPDATE cs_messages SET quality_label=$3,reviewed_by=$4,reviewed_at=now()
          WHERE workspace_id=$1 AND id=$2`,[workspaceId,req.params.id,req.body.label,accountId]);
        await insertRiskLog(tx,workspaceId,current.shopId,'quality_review','客服回复质检',
          JSON.stringify({accountId, messageId:req.params.id, label:req.body.label}));
      }
      return {id:req.params.id, label:req.body.label};
    });
  });

  route(app,'GET','/v1/cs/quality/reconciliation',{
    ...common,querystring:object({shopId:uuid,limit:integer(1,100)},[]),
  },async req => ({
    items:await rows(db,`SELECT id::text AS "messageId",shop_id AS "shopId",conversation_id AS "conversationId",
        reply_started_at AS "startedAt",reply_state AS state FROM cs_messages
      WHERE workspace_id=$1 AND ($2::uuid IS NULL OR shop_id=$2) AND ${pending}
      ORDER BY reply_started_at LIMIT $3`,[req.context.workspaceId,req.query.shopId??null,req.query.limit??50]),
  }));

  route(app,'PUT','/v1/cs/messages/:id/reconciliation',{
    ...common,params:object({id:{type:'string',pattern:'^[1-9][0-9]{0,18}$'}}),
    body:object({outcome:choice('verified_sent','verified_absent')}),
  },async req => {
    const {workspaceId,accountId} = req.context;
    const {outcome} = req.body;
    if (BigInt(req.params.id)>9223372036854775807n) throw notFound('CS message');
    return db.transaction(async tx=>{
      const item = await row(tx,`UPDATE cs_messages SET reply_state=$3
        WHERE workspace_id=$1 AND id=$2 AND ${pending} RETURNING shop_id AS "shopId"`,
      [workspaceId,req.params.id,outcome]);
      if (!item) throw notFound('Pending CS delivery');
      await insertRiskLog(tx,workspaceId,item.shopId,'cs_reconciled','人工核对发送状态',
        JSON.stringify({messageId:req.params.id,accountId,outcome}));
      return {id:req.params.id,outcome};
    });
  });

  route(app,'GET','/v1/cs/quality',{
    ...common,querystring:object({shopId:uuid,days:integer(1,90)},[]),
  },async req => {
    const {workspaceId} = req.context;
    const {shopId=null,days=7} = req.query;
    if (shopId) await getCsShop(db,workspaceId,shopId);
    const args = [workspaceId,shopId,days];
    const filter = `workspace_id=$1 AND ($2::uuid IS NULL OR shop_id=$2)
      AND created_at>=now()-$3::integer * interval '1 day'`;
    const result = await row(db, `SELECT
      count(*) FILTER(WHERE direction='in')::int AS incoming,
      count(*) FILTER(WHERE ${pending})::int AS "needsReconciliation",
      count(*) FILTER(WHERE reply_state='assisted')::int AS assisted,
      count(*) FILTER(WHERE ${auto})::int AS automatic,
      count(*) FILTER(WHERE ${auto} AND answer_source IS NOT NULL)::int AS grounded,
      count(*) FILTER(WHERE direction='out' AND replied_by='manual')::int AS manual,
      count(quality_label)::int AS reviewed,
      count(*) FILTER(WHERE quality_label='correct')::int AS correct,
      count(*) FILTER(WHERE quality_label='incorrect')::int AS incorrect,
      count(*) FILTER(WHERE quality_label='unsafe')::int AS unsafe
      FROM cs_messages WHERE ${filter}`,args);
    const events = await rows(db, `SELECT category,count(*)::int AS total FROM cs_risk_logs
      WHERE ${filter} GROUP BY category ORDER BY category`,args);
    const manual=await row(db,`SELECT count(*)::int AS pending FROM cs_manual_deliveries
      WHERE workspace_id=$1 AND ($2::uuid IS NULL OR shop_id=$2)
      AND started_at>=now()-$3::integer * interval '1 day'
      AND (state='unconfirmed' OR (state='sending' AND started_at<now()-interval '2 minutes'))`,args);
    return {days,...result,automaticPending:result.needsReconciliation,manualPending:manual.pending,
      needsReconciliation:result.needsReconciliation+manual.pending,accuracy:result.reviewed ? result.correct/result.reviewed : null,
      events:Object.fromEntries(events.map(e=>[e.category,e.total]))};
  });
}
