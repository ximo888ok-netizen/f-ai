import { createHash, randomUUID } from 'node:crypto';
import { row, rows } from '../db.js';
import { ApiError, choice, integer, invalid, notFound, object, route, text, uuid } from '../http.js';
import { audit } from '../merchant-audit.js';
import { lockPlugin } from '../plugin-policy.js';
import { isExactAdValue, isValidPddTarget } from './ops-pdd-ads.js';
import { recipientKey, reviewVersion } from './ops-delivery.js';

const common = { manager: true, feature: 'operations', tags: ['Operations approvals'] };
const columns = `id,action,requested_by AS "requestedBy",reviewed_by AS "reviewedBy",payload,
  CASE WHEN state IN ('approved','pending') AND expires_at<=now() THEN 'expired' ELSE state END AS state,
  outcome,created_at AS "createdAt",expires_at AS "expiresAt",updated_at AS "updatedAt"`;
const conflict = () => new ApiError(409, 'OPS_APPROVAL_STALE', '审批状态、操作人或参数已变化，请检查审批记录。');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
function checkIds(ids) {
  if (!ids.length || ids.some(id => typeof id !== 'string' || !isValidPddTarget(id)) || new Set(ids).size !== ids.length) {
    throw invalid('请选择不同的有效目标。');
  }
  return ids;
}

// Bind a review to its current text, shop and platform identity, without copying customer text to the audit log.
async function proposal(db, request, action) {
  const { workspaceId } = request.context;
  const b = request.body;
  if (action.startsWith('reviews/')) {
    const ids = checkIds((b.ids ?? [request.params.id]).map(id => id.toLowerCase())).sort();
    const current = await rows(db, `SELECT r.id,r.shop_id,s.platform_shop_id,s.platform_user_id,r.review_id,r.score,r.content,r.is_reported
      FROM ops_reviews r JOIN cs_shops s ON s.id=r.shop_id AND s.workspace_id=r.workspace_id
      WHERE r.workspace_id=$1 AND r.id=ANY($2::uuid[]) AND s.platform='pdd' ORDER BY r.id`, [workspaceId,ids]);
    if (current.length !== ids.length) throw notFound('Review');
    if (current.some(x => x.is_reported)) throw conflict();
    const targets=current.map(x=>recipientKey('pdd',x.platform_shop_id,x.review_id));
    if (new Set(targets).size!==ids.length) throw invalid('同一条平台评价不能重复举报。');
    if (await row(db,`SELECT 1 FROM ops_deliveries WHERE workspace_id=$1 AND kind='report'
      AND state='sent' AND recipient_hash=ANY($2::text[]) LIMIT 1`,[workspaceId,targets])) throw conflict();
    const versions=Object.fromEntries(current.map(x=>[x.id,reviewVersion(x.platform_shop_id,x.platform_user_id,
      x.review_id,x.score,x.content)]));
    return { ids, reportType:b.reportType, describes:b.describes, evidence:digest(current),targets,versions };
  }
  const shop = await row(db, `SELECT platform_shop_id,platform_user_id FROM cs_shops
    WHERE workspace_id=$1 AND id=$2 AND platform='pdd'`,[workspaceId,b.shopId]);
  if (!shop) throw notFound('PDD shop');
  const body = {...b, shopId:b.shopId.toLowerCase()};
  if (action.startsWith('ads/') && [b.maxCostYuan, b.targetRoi, ...(b.items ?? []).map(x => x.targetRoi)]
    .some(value => value !== undefined && !isExactAdValue(value))) {
    throw invalid('日预算和目标 ROI 最多保留两位小数。');
  }
  if (action === 'ads/update-bid') {
    const items = b.items?.length ? b.items : [{adId:b.adId,targetRoi:b.targetRoi}];
    if (b.items?.length && (b.adId || b.targetRoi) || items.some(x => !x.targetRoi)) throw invalid('请逐项指定目标 ROI。');
    checkIds(items.map(x => x.adId));
    delete body.adId;
    delete body.targetRoi;
    body.items = [...items].sort((x,y)=> x.adId < y.adId ? -1 : 1);
  } else if (action === 'ads/update-status') {
    body.adIds = checkIds([...b.adIds]).sort();
  } else if (action === 'enroll/execute') {
    checkIds([b.activityId]);
    body.goodsIds = checkIds([...b.goodsIds]).sort();
    if (!b.priceMap || Object.keys(b.priceMap).length !== b.goodsIds.length ||
        b.goodsIds.some(id => !Object.hasOwn(b.priceMap,id) || !Number.isSafeInteger(b.priceMap[id]) || b.priceMap[id] <= 0)) {
      throw invalid('请为每件报名商品提供以分为单位的正整数控价。');
    }
  } else checkIds([b.adId ?? b.goodsId]);
  return sorted({...body, platformShopId:shop.platform_shop_id, platformUserId:shop.platform_user_id});
}

// A different request fingerprint can still touch the same external resource.
// Serialize only the short claim transaction, not platform calls or unrelated workspaces.
function externalTargets(action,payload) {
  if (action.startsWith('reviews/')) return [
    ...payload.ids.map(id=>'review:'+id),...(payload.targets??[]).map(id=>'platform-review:'+id),
  ];
  const shop=payload.platformShopId || payload.shopId;
  if (action==='enroll/execute') return payload.goodsIds.map(id=>digest(['enroll',shop,payload.activityId,id]));
  if (action==='ads/create') return [digest(['create',shop,payload.goodsId])];
  return (payload.adIds ?? payload.items?.map(item=>item.adId) ?? [payload.adId]).map(id=>digest(['ad',shop,id]));
}

async function checkTargets(tx,workspaceId,approvalId,createdAt,action,payload) {
  const own=new Set(externalTargets(action,payload));
  const others=await rows(tx,`SELECT action,payload-'describes'::text AS payload,state FROM ops_approvals
    WHERE workspace_id=$1 AND id<>$2 AND (state IN ('running','unknown') OR
      (state IN ('succeeded','partial') AND updated_at>=$3))
    ORDER BY (state IN ('running','unknown')) DESC`,[workspaceId,approvalId,createdAt]);
  for (const previous of others) {
    if (!externalTargets(previous.action,previous.payload).some(key=>own.has(key))) continue;
    if (previous.state==='running' || previous.state==='unknown') {
      throw new ApiError(409,'OPS_TARGET_BUSY','目标已有执行中或回执待核对的操作，请先查看审批记录。');
    }
    throw conflict();
  }
}

const record = (tx,req,id,state,action,detail={}) =>
  audit(tx,req,'workspace','ops.approval.' + state,id,{action,...detail});

async function submit(db,req,action,payload,fingerprint) {
  const {workspaceId,accountId} = req.context;
  return db.transaction(async tx => {
    await tx.query(`UPDATE ops_approvals SET state='expired',updated_at=now()
      WHERE workspace_id=$1 AND fingerprint=$2 AND state IN ('pending','approved') AND expires_at<=now()`,[workspaceId,fingerprint]);
    const id = randomUUID();
    const inserted = await row(tx,`INSERT INTO ops_approvals(id,workspace_id,requested_by,action,payload,fingerprint)
      VALUES($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT DO NOTHING RETURNING id`,
      [id,workspaceId,accountId,action,JSON.stringify(payload),fingerprint]);
    if (inserted) {
      await record(tx,req,id,'pending',action);
      return id;
    }
    const open = await row(tx,`SELECT id FROM ops_approvals WHERE workspace_id=$1 AND fingerprint=$2 AND
      requested_by=$3 AND state IN ('pending','approved')`,[workspaceId,fingerprint,accountId]);
    if (!open) throw conflict();
    return open.id;
  });
}

function summarize(result,action,params) {
  const succeeded = result.results ? result.results.filter(item=>item.ok).length :
    result.successList?.length ?? result.ok?.length ?? Number(result.ok === true);
  const failed = result.failList?.length ?? result.failed?.length ?? result.failed ?? 0;
  const expected = params.ids?.length ?? params.goodsIds?.length ?? params.items?.length ?? params.adIds?.length ?? 1;
  // Partial/missing acknowledgments must never be replayed by a timer or an HTTP retry.
  const ids = params.goodsIds ?? params.adIds ?? params.items?.map(x=>x.adId) ??
    (action === 'ads/create' ? [params.goodsId] : params.adId ? [params.adId] : []);
  const receipts = action==='enroll/execute' ? [...(result.successList??[]),...(result.failList??[])].map(x=>x.goodsId)
    : action.startsWith('ads/') ? [...(result.ok??[]),...(result.failed??[]).map(x=>x.id)] : [];
  const mismatched = ids.length && (receipts.length!==ids.length || !ids.every(id=>receipts.includes(id)));
  const state = mismatched || (result.success === false && succeeded > 0) ||
    result.results?.some(item=>item.uncertain) || succeeded + failed !== expected ? 'unknown' :
    failed ? (succeeded ? 'partial' : 'failed') : 'succeeded';
  return {state,counts:{expected,succeeded,failed}};
}

export function approvedRoute(app,db,method,url,options,execute) {
  const action = url.slice('/v1/ops/'.length);
  route(app,method,url,{...options,manager:true,feature:'operations',accountRateLimit:30},async (req,reply)=>{
    const {workspaceId,accountId,kind} = req.context;
    const payload = await proposal(db,req,action);
    const fingerprint = digest([action,payload]);
    const id = req.headers['x-ops-approval-id'];
    if (!id) {
      const pending = await submit(db,req,action,payload,fingerprint);
      reply.header('x-ops-approval-id',pending);
      throw new ApiError(409,'OPS_APPROVAL_REQUIRED','操作尚未执行，请复核申请 ' + pending);
    }
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw invalid('审批编号无效。');
    // Claim durably before the outbound call. Hold neither DB locks nor a pooled connection during network I/O.
    await app.workspaceDatabaseRouter.withMemberEligibility(async (tx,eligible)=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1),734101)',[workspaceId]);
      const claim = await row(tx,`UPDATE ops_approvals SET state='running',updated_at=now()
        WHERE workspace_id=$1 AND id=$2 AND requested_by=$3 AND state='approved'
          AND expires_at>clock_timestamp() AND fingerprint=$4 RETURNING reviewed_by,created_at::text AS created_at`,[workspaceId,id,accountId,fingerprint]);
      if (!claim || (kind==='enterprise' && claim.reviewed_by===accountId)) throw conflict();
      await checkTargets(tx,workspaceId,id,claim.created_at,action,payload);
      if (digest([action,await proposal(tx,req,action)])!==fingerprint) throw conflict();
      for (const actor of new Set([accountId,claim.reviewed_by])) {
        if (!(await eligible(workspaceId,[actor],'owner','operations')) && !(await eligible(workspaceId,[actor],'admin','operations'))) throw conflict();
      }
      await lockPlugin(tx,workspaceId,'operations');
      await record(tx,req,id,'running',action);
    });
    const finish = ({state,counts}) => db.transaction(async tx=>{
      const updated = await row(tx,`UPDATE ops_approvals SET state=$3,outcome=$4::jsonb,updated_at=clock_timestamp()
        WHERE workspace_id=$1 AND id=$2 AND state='running' RETURNING id`,[workspaceId,id,state,JSON.stringify(counts)]);
      if (!updated) throw conflict();
      await record(tx,req,id,state,action,counts);
    });
    let result;
    try { result = await execute(req,reply); }
    catch {
      await finish({state:'unknown',counts:{}});
      throw new ApiError(409,'OPS_OUTCOME_UNKNOWN','执行未获明确回执，请核对平台记录，禁止自动重发。');
    }
    let outcome;
    try { outcome = summarize(result,action,payload); }
    catch { outcome = {state:'unknown',counts:{}}; }
    await finish(outcome);
    if (outcome.state==='unknown') throw new ApiError(409,'OPS_OUTCOME_UNKNOWN','回执不完整，请核对平台记录。');
    return result;
  });
}

export function registerOpsApprovals(app,db) {
  route(app,'GET','/v1/ops/approvals',{...common,querystring:object({limit:integer(1,100),offset:integer(0,1000000)},[])},
    async req=>({items:await rows(db,`SELECT `+columns+` FROM ops_approvals
      WHERE workspace_id=$1 ORDER BY updated_at DESC,id LIMIT $2 OFFSET $3`,
      [req.context.workspaceId,req.query.limit??30,req.query.offset??0])}));
  const params = object({id:uuid});
  route(app,'GET','/v1/ops/approvals/:id',{...common,params},async req=>{
    const item=await row(db,'SELECT '+columns+' FROM ops_approvals WHERE workspace_id=$1 AND id=$2',
      [req.context.workspaceId,req.params.id]);
    if (!item) throw notFound('Approval');
    return item;
  });
  route(app,'POST','/v1/ops/approvals/:id/decision',{...common,params,
    body:object({decision:choice('approve','reject','cancel')})},async req=>db.transaction(async tx=>{
    const {accountId,workspaceId,kind}=req.context;
    const next={approve:'approved',reject:'rejected',cancel:'cancelled'}[req.body.decision];
    const item=await row(tx,`UPDATE ops_approvals SET state=$4,updated_at=now(),
      reviewed_by=CASE WHEN $4='cancelled' THEN reviewed_by ELSE $3 END
      WHERE workspace_id=$1 AND id=$2 AND expires_at>now() AND
        (($4='cancelled' AND requested_by=$3 AND state IN ('pending','approved')) OR
         ($4<>'cancelled' AND state='pending' AND (NOT $5::boolean OR requested_by<>$3))) RETURNING `+columns,
      [workspaceId,req.params.id,accountId,next,kind==='enterprise']);
    if (!item) throw conflict();
    await record(tx,req,item.id,item.state,item.action);
    return item;
  }));
  route(app,'POST','/v1/ops/approvals/:id/reconcile',{...common,params,
    body:object({state:choice('failed','succeeded','partial'),reference:text(128)})},async req=>db.transaction(async tx=>{
    const {workspaceId,accountId,kind}=req.context;
    if (!req.body.reference.trim()) throw invalid('须提供核验凭据编号。');
    const current=await row(tx,`SELECT action,payload FROM ops_approvals WHERE workspace_id=$1 AND id=$2
      AND (state='unknown' OR (state='running' AND updated_at<now()-interval '30 minutes')) FOR UPDATE`,
    [workspaceId,req.params.id]);
    if (!current) throw conflict();
    if (current.action.startsWith('reviews/')) {
      const receipts=await rows(tx,`SELECT target_id,state FROM ops_deliveries WHERE workspace_id=$1
        AND approval_id=$2 AND kind='report' FOR SHARE`,[workspaceId,req.params.id]);
      if (receipts.some(r=>!['sent','absent'].includes(r.state))) throw conflict();
      const count=receipts.filter(r=>r.state==='sent').length;
      const expected=count===current.payload.ids.length?'succeeded':count?'partial':'failed';
      if (req.body.state!==expected) throw conflict();
    }
    const evidence = {reconciledBy:accountId,referenceHash:digest(req.body.reference)};
    const item=await row(tx,`UPDATE ops_approvals SET state=$4,outcome=$5::jsonb,updated_at=now()
      WHERE workspace_id=$1 AND id=$2 AND (NOT $6::boolean OR requested_by<>$3) AND
        (state='unknown' OR (state='running' AND updated_at<now()-interval '30 minutes')) RETURNING `+columns,
      [workspaceId,req.params.id,accountId,req.body.state,JSON.stringify(evidence),kind==='enterprise']);
    if (!item) throw conflict();
    await record(tx,req,item.id,'reconciled',item.action,{...evidence,state:item.state});
    return item;
  }));
}
