import { row, rows } from '../db.js';
import { retrieve, rankedSentences, termsFor, knowledgeConflict } from '../knowledge-retrieval.js';
import { searchTerms } from '../customer-answer.js';
import { catalogAnswer } from '../knowledge-bridge-catalog.js';

const dispute = /投诉|赔偿|赔付|退差价|转人工|人工客服|仅退款|要求退款|马上退钱|申请补偿|起诉|12315/;
const sensitive = /(?:退款|退全款|退钱|退费|退差价|赔付|赔偿|补偿|返现|补发|补寄|免单|报销|打款|转账)/;
// Distinguish claims about an outcome from advice on submitting an application.
const action = /退款|退全款|退钱|退费|退差价|退回款项|退回货款|补发|补寄/.source;
const when = /今天|今日|明日|明天|今晚|明早|后天|当日|当天|[一二两三四五六七八九十\d]{1,5}(?:个?工作日|点|时|小时|天|分钟|日)(?:之?内|后)?/.source;
const completed = new RegExp('(?:' + action + ')(?:申请|审核|处理)?(?:已经?)?(?:成功|完成|通过|批准|办妥|退回)(?!后|时|与否|的条件)');
const committed = new RegExp('(?:自动|已(?:成功|完成)?|将(?:会)?|(?:' + when + ')(?:我们|平台|店铺)?(?:就|会|将|将会|可|内|为您|自动){0,4})(?:' + action + ')(?!申请|请求)');
const completionDeadline = new RegExp('(?:' + action + ')(?:申请)?(?:将|会|将在|将于|在|于)?(?:' + when + ')(?:自动)?(?:完成|通过|退回|发出)');
const guarantee = /(?:一定|保证|承诺|确保|包到|百分之百|绝对|必定|肯定|100%)/;
const fulfillment = /发货|发出|发走|出库|送达|到货|送到|补寄|到账|到手|揽收/;
const shippingDeadline = /(?:今天|今日|明日|明天|今晚|明早|当日|当天|立即|马上|最快|最晚|现在|[一二两三四五六七八九十\d]{1,5}(?:点|时|小时|天|分钟|日)(?:之?内)?).{0,8}(?:发货|发出|发走|出库|送达|到货|送到|到手|揽收)/;
const privateData = /(?:1[3-9]\d{9}|验证码|收款码|私人微信|加我微信|银行卡号|<think|<toolcall|(?:^|\W)sk[a-z0-9]{12}|[a-z0-9]+@[a-z0-9]+)/i;

export function unsafeAnswer(text, published = false) {
  const value = String(text ?? '').normalize('NFKC').replace(/[\s\p{Cf}，、。！：；,.;:_*~\-]/gu,'');
  return privateData.test(value) || completed.test(value) || committed.test(value) || completionDeadline.test(value) ||
    (sensitive.test(value) && /已为|已经|已退|已处理|已给|直接|马上|立刻|立即|全额|免费|给您|给你|同意|安排|无条件|保证|承诺|一定|补偿|赔偿|赔付|免单|返现|打款|转账|原路退|到账|[¥￥]|\d+元/.test(value)) ||
    (guarantee.test(value) && (fulfillment.test(value) || sensitive.test(value))) ||
    (shippingDeadline.test(value) && !(published && /^\d{1,4}小时(?:之?内)?发货$/.test(value)));
}

const blocked = code => ({blocked:code});
const clean = s => String(s ?? '').normalize('NFKC').trim().toLowerCase();
const specs = value => clean(value).replace(/[\s\p{Cf}]+/gu,'').match(
  /(?:\d{1,12}(?:\.\d{1,8})?|[零〇一二两三四五六七八九十百千万]{1,12})(?:公斤|千克|克|斤|两|毫升|升|毫克|厘米|毫米|kg|mg|ml|mm|cm|g|只|件|盒|片|袋|包|支|瓶|罐|枚|粒|双|套|条|卷)/gu,
) ?? [];
function specMismatch(question,evidence) {
  const available = new Set(specs(evidence));
  return specs(question).some(spec=>!available.has(spec));
}
const skuMentioned = (text, sku) => {
  const key = clean(sku);
  return key.length >= 2 && new RegExp('(?:^|[^a-z0-9_-])' + RegExp.escape(key) + '(?![a-z0-9_-])','u').test(clean(text));
};

async function selectProduct(db, workspaceId, scope, turn) {
  const {goodsRef,skuRef,content} = turn;
  const explicit = scope.links.filter(link=>skuMentioned(content,link.sku));
  if (new Set(explicit.map(link=>link.productId)).size > 1) return blocked('cs_ambiguous');
  let product;
  if (goodsRef || skuRef) {
    const matching = scope.links.filter(link=>link.goodsId===goodsRef && link.skuId===skuRef);
    if (matching.length !== 1 || (explicit.length && explicit[0].productId !== matching[0].productId)) {
      return blocked('cs_ambiguous');
    }
    product = matching[0];
  } else if (explicit.length) {
    product = explicit[0];
  } else if (scope.links.length && !specs(content).length &&
      !/换一|另外|其他|其它|别的|[大中小][号袋包份瓶盒]|型号|规格|sku|[a-z]+[-_]\d+/iu.test(clean(content))) {
    // Continue only the same conversation after an unambiguous platform reference.
    const card = await row(db, `SELECT goods_ref AS goods,sku_ref AS sku,answer_source AS source FROM cs_messages
      WHERE workspace_id=$1 AND conversation_id=$2 AND customer_uid=$3
        AND id<$4 AND created_at>now()-interval '15 minutes' ORDER BY id DESC LIMIT 1`,
    [workspaceId,turn.conversationId,turn.customerUid,turn.id]);
    if (card?.goods) product = scope.links.find(link=>link.goodsId===card.goods && link.skuId===card.sku);
    if (card?.source?.scopeRevision===scope.revision && card.source.productId) {
      product = scope.links.find(link=>link.productId===card.source.productId);
    }
  } else if (scope.links.length) {
    return blocked('cs_ambiguous');
  }
  if (!product) return {productId:null};
  const current = await row(db,'SELECT id,sku FROM studio_products WHERE workspace_id=$1 AND id=$2',[workspaceId,product.productId]);
  if (!current || current.sku !== product.sku) return blocked('cs_scope_changed');
  return {...current,goodsId:product.goodsId,skuId:product.skuId};
}

async function enterprise(db, workspaceId, scope, turn) {
  if (!scope.baseIds.length) return blocked('cs_scope_changed');
  const member = await row(db, `SELECT role FROM memberships WHERE workspace_id=$1
    AND account_id=$2 AND state='active' AND role<>'member'`,[workspaceId,scope.accountId]);
  if (!member) return blocked('cs_scope_changed');
  const product = await selectProduct(db,workspaceId,scope,turn);
  if (product.blocked) return product;
  const original = turn.content.trim();
  const topic = product.sku && skuMentioned(original,product.sku)
    ? original.replace(new RegExp(RegExp.escape(product.sku),'igu'),' ').trim() : '';
  // A trusted SKU has already selected its product. A separate article code in
  // the question must still be looked up literally by the shared retriever.
  const query = (topic || original).slice(0,256);
  const direct=await catalogAnswer(db,workspaceId,turn.shopId,product.goodsId,product.skuId,original);
  if (direct?.blocked) return direct;
  if (direct) {
    if (specMismatch(topic || original,direct.title)) return blocked('cs_ambiguous');
    return {text:direct.text,source:{...direct.source,scopeRevision:scope.revision,productId:product.id}};
  }
  const {items,conflict} = await retrieve(db,{workspaceId,accountId:scope.accountId,role:member.role},
    {mode:'customer',baseIds:scope.baseIds,subjectId:product.id,query,shopId:turn.shopId,
      goodsId:product.goodsId,skuId:product.skuId});
  if (conflict) return blocked('cs_conflict');
  // Automatic answers use published, explicitly customer-scoped sentences only.
  // Semantic-only matches need an operator. Never send a whole document or private prompts.
  const hit = items.find(item=>item.matchedBy==='content');
  if (!hit) return blocked('cs_no_evidence');
  const [text] = rankedSentences(hit.snippet,query,termsFor(query,true));
  if (!text || text.length>450 || text.startsWith('…')) return blocked('cs_no_evidence');
  // Search can be truncated, but a contradictory size at the end of the turn still counts.
  if (specMismatch(topic || original,hit.snippet)) return blocked('cs_ambiguous');
  return {text,source:{type:'enterprise',scopeRevision:scope.revision,productId:product.id??null,
    baseId:hit.baseId,documentId:hit.documentId,revision:hit.revision,ordinal:hit.ordinal}};
}

async function local(db,workspaceId,shop,turn) {
  const query = turn.content.trim();
  const direct=await catalogAnswer(db,workspaceId,shop.id,turn.goodsRef,turn.skuRef??'',query,true);
  if (direct?.blocked) return direct;
  if (direct) {
    if (specMismatch(query,direct.title)) return blocked('cs_ambiguous');
    return {text:direct.text,source:direct.source};
  }
  const terms = searchTerms(query).filter(term=>!['请问','多少','多久','时间','有货','店铺'].includes(term));
  // The shop FAQ is only used for shops which have never delegated an enterprise base.
  // Apply the cap before any auto-answer and fail closed on an ambiguous product.
  const hits = await rows(db,`SELECT id,kind,title,content,goods_id AS goods,metadata->>'skuId' AS sku
    FROM cs_knowledge WHERE workspace_id=$1 AND platform=$2 AND enabled
    AND (shop_id=$3 OR (shop_id IS NULL AND kind='faq' AND goods_id=''))
    AND (kind='faq' AND goods_id='' OR $4='' OR goods_id=$4)
    AND (strpos(lower($5), lower(title))>0 OR strpos(lower(content), lower($5))>0 OR
      EXISTS(SELECT 1 FROM unnest($6::text[]) t WHERE strpos(lower(title),t)>0 OR strpos(lower(content),t)>0))
    ORDER BY updated_at DESC LIMIT 21`, [workspaceId,shop.platform,shop.id,turn.goodsRef,query,terms]);
  const matches = hits.filter(hit => hit.kind==='product' || hit.goods);
  if (matches.length) {
    const eligible = matches.filter(hit=>turn.skuRef ? hit.sku===turn.skuRef : !hit.sku);
    if (hits.length>20 || eligible.length!==1 || (!turn.skuRef && matches.length!==1)) return blocked('cs_ambiguous');
    const product = eligible[0];
    if (!turn.goodsRef && !terms.some(term=>clean(product.title).includes(term))) return blocked('cs_ambiguous');
    if (specMismatch(query,product.title+' '+product.content)) return blocked('cs_ambiguous');
    // Only compare the chosen variant against policies that also apply to this shop.
    const applicable = hits.filter(hit=>hit===product || (hit.kind==='faq' && !hit.goods && !hit.sku));
    if (knowledgeConflict(applicable,query)) return blocked('cs_conflict');
    return {text:product.title+'，'+product.content, source:{type:'shop',id:product.id}};
  }
  if (turn.goodsRef || turn.skuRef) return blocked('cs_no_evidence');
  if (hits.length>20 || knowledgeConflict(hits,query)) return blocked('cs_conflict');
  if (hits.length) {
    if (specMismatch(query,hits[0].title+' '+hits[0].content)) return blocked('cs_ambiguous');
    return {text:hits[0].content,source:{type:'shop',id:hits[0].id}};
  }
  if (specs(query).length) return blocked('cs_no_evidence');
  return {...blocked('cs_no_evidence'),allowRules:true};
}

export async function resolveReply(db,workspaceId,shop,turn) {
  if (!turn || turn.workspaceId!==workspaceId || turn.shopId!==shop.id || shop.workspaceId!==workspaceId ||
      turn.direction!=='in' || !turn.content.trim()) return blocked('cs_no_evidence');
  if (dispute.test(turn.content)) return blocked('cs_high_risk');
  const current = await row(db,`SELECT knowledge_scope AS scope FROM cs_shops
    WHERE workspace_id=$1 AND id=$2 AND platform=$3 AND account_role='cs'`,[workspaceId,shop.id,shop.platform]);
  if (!current) return blocked('cs_scope_changed');
  if (current.scope) return enterprise(db,workspaceId,current.scope,turn);
  if (shop.platform==='pdd' && !turn.goodsRef && !turn.skuRef && /订单|物流|快递单号/.test(turn.content)) {
    return {order:true};
  }
  return local(db,workspaceId,shop,turn);
}

export async function safeDraft(db,workspaceId,shop,turn) {
  const result = await resolveReply(db,workspaceId,shop,turn);
  if (!result.text || unsafeAnswer(result.text) || result.text.length>500) {
    return {text:'当前问题需要人工客服核实服务政策，请稍候。',model:'',handoff:true,reason:result.blocked??'cs_manual_review'};
  }
  return {text:result.text,model:'',handoff:false,source:result.source};
}
