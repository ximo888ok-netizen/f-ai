import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, array, bool, integer, invalid, object, route, text, uuid } from './http.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { bridgeKey, customerShop } from './knowledge-bridge.js';

const lifespan=15*60*1000;
const nonnegative=n=>Number.isSafeInteger(n) && n>=0;
const itemSchema=object({
  goodsId:text(128),skuId:text(128,0),title:text(200),available:bool,
  priceMinor:integer(1,1_000_000_000),stock:integer(0,1_000_000_000),observedAt:{type:'string',format:'date-time'},
},['goodsId','title','available','observedAt']);

// Only an explicit negative observation can take an item off sale. A missing
// item on one page of results has no meaning. Older snapshots cannot win races.
export async function saveCatalog(db,req,shopId,items,source='manager') {
  const w=req.context.workspaceId;
  return db.transaction(async tx=>{
    const shop=await customerShop(tx,w,shopId,null,true);
    if (!shop.customerId) throw invalid('请先关联同一平台店铺的客服账号。');
    const seen=new Set();
    let synced=0;
    for (const item of items) {
      const goodsId=item.goodsId.trim(),skuId=(item.skuId??'').trim(),title=item.title.trim();
      const instant=Date.parse(item.observedAt);
      if (!goodsId || !title || !Number.isFinite(instant) || instant>Date.now()+5000 ||
        (item.available && !nonnegative(item.stock) && !(nonnegative(item.priceMinor)&&item.priceMinor>0)))
        throw invalid('请核对商品、观测时间、分为单位的价格和库存。');
      const key=bridgeKey('catalog',shop.customerId,goodsId,skuId);
      if (seen.has(key)) throw invalid('同批商品规格重复。');
      seen.add(key);
      const metadata={skuId,available:item.available,observedAt:new Date(instant).toISOString(),
        stock:nonnegative(item.stock)?item.stock:null,
        priceMinor:nonnegative(item.priceMinor)&&item.priceMinor>0?item.priceMinor:null,
        priceKind:item.priceKind??'exact',source};
      const content=!item.available?'商品已下架':[
        metadata.priceMinor!==null?`${metadata.priceKind==='minimum'?'最低拼单价':metadata.priceKind==='market'?'市场参考价':'售价'} ¥${(metadata.priceMinor/100).toFixed(2)}`:null,
        metadata.stock!==null?'库存 '+metadata.stock:null,
      ].filter(Boolean).join('，');
      const saved=await row(tx,`INSERT INTO cs_knowledge(id,workspace_id,shop_id,platform,kind,goods_id,title,
          content,metadata,enabled,bridge_source,bridge_key)
        VALUES($1,$2,$3,$4,'product',$5,$6,$7,$8::jsonb,false,'catalog',$9)
        ON CONFLICT(workspace_id,bridge_key) DO UPDATE SET
          title=excluded.title,content=excluded.content,metadata=excluded.metadata,updated_at=now()
        WHERE cs_knowledge.bridge_source='catalog'
          AND (cs_knowledge.metadata->>'observedAt')::timestamptz < (excluded.metadata->>'observedAt')::timestamptz
        RETURNING id`,[randomUUID(),w,shop.customerId,shop.platform,goodsId,title,content,JSON.stringify(metadata),key]);
      if (saved) synced++;
      else {
        const current=await row(tx,`SELECT title,metadata FROM cs_knowledge WHERE workspace_id=$1 AND bridge_key=$2`,[w,key]);
        if (current?.metadata.observedAt===metadata.observedAt &&
          (current.title!==title || Object.keys(metadata).some(k=>current.metadata[k]!==metadata[k])))
          throw new ApiError(409,'CATALOG_CONFLICT','同一观测时间有不同的价格、库存或商品资料。');
      }
    }
    if (synced) await auditWorkspaceResource(tx,req,'knowledge-catalog.updated',shop.customerId,{source,synced});
    return {synced,totalScanned:items.length,unchanged:items.length-synced};
  });
}

export function registerCatalog(app,db,common) {
  route(app,'POST','/v1/cs/knowledge/catalog',{...common,body:object({shopId:uuid,items:array(itemSchema,100,1)})},
    req=>saveCatalog(db,req,req.body.shopId,req.body.items));
}

export async function catalogAnswer(db,w,shopId,goodsId,skuId,query,allowLegacy=false) {
  const wantsPrice=/价格|售价|卖价|多少钱|几块|单价|多少元|拼单价/.test(query);
  const wantsStock=/库存|有货|缺货|剩多少|还有货|有现货|下架|售罄/.test(query);
  const dynamic=wantsPrice || wantsStock;
  const unknown={blocked:'cs_no_evidence'};
  if (!goodsId) return dynamic && !allowLegacy ? unknown : null;
  const items=await rows(db,`SELECT id,metadata,title FROM cs_knowledge
    WHERE workspace_id=$1 AND shop_id=$2 AND goods_id=$3 AND bridge_source='catalog'
    AND (metadata->>'skuId'=$4 OR metadata->>'skuId'='')`,[w,shopId,goodsId,skuId]);
  const hit=items.find(x=>x.metadata.skuId===skuId);
  if (items.some(x=>!x.metadata.available)) return unknown;
  if (!dynamic) return null;
  if (!hit) return allowLegacy && !items.length ? null : unknown;
  const {observedAt,priceMinor,priceKind,stock}=hit.metadata;
  if (Date.now()-Date.parse(observedAt)>lifespan || (wantsPrice && (priceMinor===null || priceKind==='market')) ||
      (wantsStock && stock===null)) return unknown;
  const text=[wantsPrice && `${priceKind==='minimum'?'最低拼单价':'售价'} ¥${(priceMinor/100).toFixed(2)}`,
    wantsStock && (stock>0?'目前有货':'当前缺货')].filter(Boolean).join('，')+'，请以商品页实时信息为准。';
  return {text,title:hit.title,source:{type:'catalog',id:hit.id,observedAt}};
}
