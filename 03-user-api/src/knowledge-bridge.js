// Store intake separately from the active enterprise document. A legacy client
// that supplies no mapping can only save a disabled candidate.
import { createHash, randomUUID } from 'node:crypto';
import { row } from './db.js';
import { ApiError, invalid, notFound, object, route, text, uuid, integer } from './http.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { createKnowledgeDocument } from './workspace.js';
import { documentVisible } from './knowledge-access-policy.js';

export const destinationFields = {
  shopId:uuid, baseId:uuid, productId:uuid, goodsId:text(128,0), skuId:text(128,0),
  scopeRevision:integer(1,2147483647),
};
const clean = x => (x ?? '').trim();
export const bridgeKey = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const mismatch = () => new ApiError(409,'KNOWLEDGE_TARGET_CHANGED','请核对客服店铺、知识范围、商品和规格映射。');
const fields = `id,shop_id AS "shopId",platform,kind,goods_id AS "goodsId",title,content,enabled,
  metadata,bridge_document_id AS "documentId",bridge_source AS source`;

// Resolve a paired operations account by tenant + platform + platform shop ID.
// An unrelated account must never provide a target for this shop.
export async function customerShop(tx,w,id,platform,lock=false) {
  const shop = await row(tx,`SELECT s.id,s.platform,s.account_role AS role,c.id AS "customerId",
      c.knowledge_scope AS scope
    FROM cs_shops s LEFT JOIN cs_shops c ON c.workspace_id=s.workspace_id
      AND c.platform=s.platform AND c.platform_shop_id=s.platform_shop_id AND c.account_role='cs'
    WHERE s.workspace_id=$1 AND s.id=$2`,[w,id]);
  if (!shop || (platform && shop.platform!==platform)) throw notFound('Shop');
  if (lock && shop.customerId) {
    const target = await row(tx,`SELECT knowledge_scope AS scope FROM cs_shops
      WHERE workspace_id=$1 AND id=$2 AND account_role='cs' FOR UPDATE`,[w,shop.customerId]);
    if (!target) throw mismatch();
    shop.scope=target.scope;
  }
  return shop;
}

export async function mappedProduct(tx,w,scope,goodsId,skuId) {
  const link = scope?.links.find(l=>l.goodsId===goodsId && l.skuId===skuId);
  if (!link) return null;
  return row(tx,'SELECT id,sku FROM studio_products WHERE workspace_id=$1 AND id=$2 AND sku=$3',
    [w,link.productId,link.sku]);
}

async function submit(tx,req,entry,dest) {
  const w=req.context.workspaceId;
  const shop=await customerShop(tx,w,dest.shopId,entry.platform,true);
  const baseId=dest.baseId.toLowerCase();
  const {scope,customerId}=shop;
  if (!scope?.baseIds.includes(baseId) || (dest.scopeRevision && scope.revision!==dest.scopeRevision)) throw mismatch();
  if (entry.shopId && entry.shopId!==customerId && entry.shopId!==shop.id) throw mismatch();
  const goodsId=clean(dest.goodsId ?? entry.goodsId), skuId=clean(dest.skuId ?? entry.metadata.skuId);
  if ((entry.goodsId && entry.goodsId!==goodsId) || (entry.metadata.skuId && entry.metadata.skuId!==skuId)) throw mismatch();
  const product=goodsId ? await mappedProduct(tx,w,scope,goodsId,skuId) : null;
  if ((entry.kind==='product' || goodsId || skuId || dest.productId) &&
      (!product || (dest.productId && product.id!==dest.productId.toLowerCase()))) throw mismatch();
  if (entry.documentId) {
    if(entry.metadata.baseId!==baseId || entry.metadata.productId!==(product?.id??null) ||
      entry.goodsId!==goodsId || entry.metadata.skuId!==skuId) throw mismatch();
    return entry;
  }
  if (!await row(tx,`SELECT 1 FROM knowledge_bases WHERE workspace_id=$1 AND id=$2
    AND purpose IN ('customer','general') FOR UPDATE`,[w,baseId])) throw mismatch();
  const doc=await createKnowledgeDocument(tx,req,baseId,{
    name:entry.title,content:entry.content,category:entry.kind==='faq'?'客服问答':'商品资料',
    customerScope:product ? {productId:product.id} : {general:true},publication:'pending',
  });
  await tx.query(`UPDATE documents SET bridge_shop_id=$3,bridge_goods_id=$4,bridge_sku_id=$5
    WHERE workspace_id=$1 AND id=$2`,[w,doc.id,customerId,goodsId,skuId]);
  const metadata={...entry.metadata,baseId,skuId,productId:product?.id??null};
  const result=await row(tx,`UPDATE cs_knowledge SET bridge_document_id=$3,shop_id=$4,
    goods_id=$5,metadata=$6::jsonb,updated_at=now(),content='请在企业知识库查看当前版本'
    WHERE workspace_id=$1 AND id=$2 RETURNING ${fields}`,
  [w,entry.id,doc.id,customerId,goodsId,JSON.stringify(metadata)]);
  await auditWorkspaceResource(tx,req,'knowledge-bridge.submitted',entry.id,
    {documentId:doc.id,shopId:customerId,baseId,scopeRevision:scope.revision});
  return result;
}

async function status(tx,req,entry) {
  const w=req.context.workspaceId;
  const result={entry,status:'needs_mapping',active:false};
  if (!entry.documentId) return result;
  const shop=await customerShop(tx,w,entry.shopId,entry.platform);
  const doc=await row(tx,`SELECT d.publication,d.revision,d.base_id AS "baseId",
      d.expires_at<=now() AS expired,b.purpose,
      ${documentVisible('d','$3',true)} AND EXISTS(SELECT 1 FROM memberships
        WHERE workspace_id=$1 AND account_id=$3 AND role<>'member' AND state='active') AS visible
    FROM documents d JOIN knowledge_bases b ON b.workspace_id=d.workspace_id AND b.id=d.base_id
    WHERE d.workspace_id=$1 AND d.id=$2 AND ${documentVisible('d','$4')}`,
    [w,entry.documentId,shop.scope?.accountId??null,req.context.accountId]);
  if (!doc) throw notFound('Document');
  const product=entry.goodsId && await mappedProduct(tx,w,shop.scope,entry.goodsId,entry.metadata.skuId);
  const connected=shop.scope?.baseIds.includes(doc.baseId) && ['customer','general'].includes(doc.purpose)
    && (!entry.goodsId || product?.id===entry.metadata.productId);
  const state=doc.publication==='archived'?'withdrawn':doc.expired?'expired':
    !connected?'needs_mapping':doc.publication!=='published'?doc.publication:doc.visible?'active':'restricted';
  return {...result,status:state,active:state==='active',documentId:entry.documentId,
    baseId:doc.baseId,revision:doc.revision,publication:doc.publication};
}

export async function intake(tx,req,source,data) {
  const w=req.context.workspaceId;
  const title=clean(data.title),content=clean(data.content),goodsId=clean(data.goodsId),skuId=clean(data.skuId);
  if (!title || !content || title.length>200 || content.length>8000) throw invalid('请提供有效的候选知识。');
  const shop=data.shopId ? await customerShop(tx,w,data.shopId,data.platform) : null;
  const id=shop?.customerId ?? shop?.id ?? null;
  const key=bridgeKey(source,data.platform,id,goodsId,skuId,data.baseId?.toLowerCase()??null,title,content);
  // Take the row lock even on replay, before checking for a previously submitted document.
  let entry=await row(tx,`INSERT INTO cs_knowledge(id,workspace_id,shop_id,platform,kind,goods_id,title,content,
      metadata,enabled,bridge_source,bridge_key)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,false,$10,$11)
    ON CONFLICT(workspace_id,bridge_key) DO UPDATE SET bridge_key=excluded.bridge_key RETURNING ${fields}`,
  [randomUUID(),w,id,data.platform,source==='listing'?'product':'faq',goodsId,title,content,
    JSON.stringify({skuId,createdBy:req.context.accountId}),source,key]);
  if (data.baseId) {
    if (!shop?.customerId) throw mismatch();
    entry=await submit(tx,req,entry,data);
  }
  return status(tx,req,entry);
}

export function registerBridgeRoutes(app,db,common) {
  const path='/v1/cs/knowledge/:id';
  const params=object({id:uuid});
  async function read(tx,req,lock) {
    const item=await row(tx,`SELECT ${fields} FROM cs_knowledge WHERE workspace_id=$1 AND id=$2
      AND bridge_source IN ('listing','learned') ${lock?'FOR UPDATE':''}`,
    [req.context.workspaceId,req.params.id]);
    if (!item) throw notFound('Knowledge candidate');
    return item;
  }
  route(app,'GET',path+'/status',{...common,params},async req=>status(db,req,await read(db,req,false)));
  route(app,'POST',path+'/submit',{...common,params,
    body:object(destinationFields,['shopId','baseId'])},req=>db.transaction(async tx=>{
    const item=await read(tx,req,true);
    return status(tx,req,await submit(tx,req,item,req.body));
  }));
}
