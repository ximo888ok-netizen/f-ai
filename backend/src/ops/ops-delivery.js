import { createHash, randomUUID } from 'node:crypto';
import { currentOpsSources } from './ops-knowledge.js';
import { row, rows } from '../db.js';
import { ApiError, choice, integer, invalid, object, route, text, uuid } from '../http.js';
import { audit } from '../merchant-audit.js';
import { isBuyerBlacklisted } from './ops-parity-store.js';
import { countTodaySentInvites, markOpsReviewReplied, markOpsReviewReported } from './ops-store.js';

const conflict = () => new ApiError(409,'OPS_DELIVERY_CONFLICT','内容已变化、已处理或回执待核对，请刷新记录。');
const hash=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
export const recipientKey=(platform,shop,id)=>hash([platform,shop,id]);
export const reviewVersion=(shop,operator,id,score,content)=>hash([shop,operator,id,score,content]);
const pending = "(state='unknown' OR (state='sending' AND updated_at<=now()-interval '30 minutes'))";
const changed = async (tx,req,id,kind,targetId,state,proof={}) => audit(tx,req,'workspace','ops.delivery.'+state,
  id,{kind,targetId,...proof});

// Serialize the shop quota and claim each recipient before any external request.
// A shared target key covers overlapping single/batch requests and different approvals.
async function reserve(db,req,shop,target,kind,dailyLimit) {
  const {workspaceId,accountId} = req.context;
  return db.transaction(async tx=>{
    await row(tx,'SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[workspaceId]);
    if (await row(tx,'SELECT 1 FROM workspace_database_routes WHERE workspace_id=$1',[workspaceId])) throw conflict();
    const shops=await rows(tx,`SELECT id,platform_user_id FROM cs_shops WHERE workspace_id=$1 AND platform=$2
      AND platform_shop_id=$3 ORDER BY id FOR UPDATE`,[workspaceId,shop.platform,shop.platformShopId]);
    const shopIds=shops.map(s=>s.id);
    if (!shop.platformShopId || !shops.some(s=>s.id===shop.id && s.platform_user_id===shop.platformUserId) ||
        shop.platform!==target.platform || target.shopId!==shop.id) throw conflict();
    const externalId=kind==='invite'?target.orderId:target.reviewId;
    if (!externalId?.trim()) throw conflict();
    const recipient=recipientKey(shop.platform,shop.platformShopId,externalId);
    const key=[workspaceId,shop.id,target.id];
    if (kind==='invite') {
      const buyers = new Set([target.buyerUid,target.buyerEncodeId].filter(Boolean));
      if (!buyers.size) throw invalid('缺少买家标识。');
      for (const uid of buyers) if (await isBuyerBlacklisted(tx,shopIds,uid)) throw invalid('该买家已在邀评黑名单中。');
      if (await countTodaySentInvites(tx,shopIds)>=dailyLimit) throw conflict();
      if (await row(tx,`SELECT 1 FROM ops_invites WHERE workspace_id=$1 AND shop_id=ANY($2::uuid[])
        AND order_id=$3 AND (status IN ('reviewed','skipped','sending','sent') OR sent_at IS NOT NULL)`,[workspaceId,shopIds,externalId])) throw conflict();
      const claimed=await row(tx,`UPDATE ops_invites SET status='sending',updated_at=now()
        WHERE workspace_id=$1 AND shop_id=$2 AND id=$3 AND buyer_uid=$4 AND buyer_encode_id=$5
        AND status='pending' AND sent_at IS NULL RETURNING id`,[...key,target.buyerUid,target.buyerEncodeId]);
      if (!claimed) throw conflict();
    } else {
      const review=await row(tx,`SELECT reply_status,is_reported,content,score FROM ops_reviews WHERE workspace_id=$1
        AND shop_id=$2 AND id=$3 AND review_id=$4 FOR UPDATE`,[...key,target.reviewId]);
      if (!review || review.content!==target.content || review.score!==target.score ||
        (kind==='report' ? review.is_reported : review.reply_status!==0)) throw conflict();
      if (await row(tx,`SELECT 1 FROM ops_reviews WHERE workspace_id=$1 AND shop_id=ANY($2::uuid[])
        AND review_id=$3 AND (CASE WHEN $4 THEN is_reported ELSE reply_status<>0 END)`,[workspaceId,shopIds,externalId,kind==='report'])) throw conflict();
      if (kind==='report') {
        const approval=await row(tx,`SELECT payload FROM ops_approvals WHERE workspace_id=$1 AND id=$2
          AND requested_by=$3 AND state='running' FOR SHARE`,[workspaceId,req.headers['x-ops-approval-id'],accountId]);
        if (approval?.payload?.versions?.[target.id]!==reviewVersion(shop.platformShopId,shop.platformUserId,
          target.reviewId,review.score,review.content)) throw conflict();
      }
    }
    const id=randomUUID();
    const claimed=await row(tx,`INSERT INTO ops_deliveries(id,workspace_id,shop_id,actor_id,kind,target_id,approval_id,recipient_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING id`,
    [id,workspaceId,shop.id,accountId,kind,target.id,kind==='report' ? req.headers['x-ops-approval-id'] : null,recipient]);
    if (!claimed) throw conflict();
    await changed(tx,req,id,kind,target.id,'sending');
    return id;
  });
}

export async function deliverOnce({db,req,shop,target,kind,dailyLimit,send,commit}) {
  const id=await reserve(db,req,shop,target,kind,dailyLimit);
  const finish = (state,receipt) => db.transaction(async tx=>{
    const found=await row(tx,`UPDATE ops_deliveries SET state=$3,updated_at=now()
      WHERE workspace_id=$1 AND id=$2 AND state='sending' RETURNING id`,[req.context.workspaceId,id,state]);
    if (!found) throw conflict();
    await changed(tx,req,id,kind,target.id,state);
    return state==='sent' ? commit(tx,receipt) : null;
  });
  try {
    const receipt=await send();
    if (receipt?.ok!==true) throw conflict();
    return await finish('sent',receipt);
  } catch {
    // If the DB itself is down, the durable 'sending' claim still prevents replay.
    await finish('unknown');
    throw new ApiError(409,'OPS_OUTCOME_UNKNOWN','未确认平台回执，请人工核对后处理。');
  }
}

export async function deliverReview({db,req,shop,review,kind,send,content}) {
  if (kind==='reply' && !['pdd','douyin'].includes(shop.platform)) throw invalid('暂不支持该平台提交回评。');
  if (kind==='reply' && !content?.trim()) throw invalid('回复内容不能为空。');
  if(kind==='reply' && review.aiDraft && review.aiDraft.trim()===content.trim() &&
     !await currentOpsSources(db,req.context,review.knowledgeSources))
    throw new ApiError(409,'OPS_KNOWLEDGE_CHANGED','原回复依据已失效，请重新生成。');
  return deliverOnce({db,req,shop,target:review,kind,send,commit:tx=>kind==='reply'
    ? markOpsReviewReplied(tx,req.context.workspaceId,review.id,content.trim())
    : markOpsReviewReported(tx,req.context.workspaceId,review.id,req.body)});
}

export function registerDeliveries(app,db) {
  const common={manager:true,feature:'operations',tags:['Operations delivery']};
  route(app,'GET','/v1/ops/deliveries',{...common,querystring:object({shopId:uuid,limit:integer(1,100),offset:integer(0,1000000)},[])},
    async req=>({items:await rows(db,`SELECT id,shop_id AS "shopId",kind,target_id AS "targetId",actor_id AS "actorId",
      approval_id AS "approvalId",state,created_at AS "createdAt" FROM ops_deliveries
      WHERE workspace_id=$1 AND ($2::uuid IS NULL OR shop_id=$2) AND `+pending+
      ' ORDER BY created_at,id LIMIT $3 OFFSET $4',[req.context.workspaceId,req.query.shopId??null,req.query.limit??30,req.query.offset??0])}));
  route(app,'POST','/v1/ops/deliveries/:id/reconcile',{...common,params:object({id:uuid}),
    body:object({outcome:choice('verified_sent','verified_absent'),reference:text(128)})},async req=>db.transaction(async tx=>{
    const {workspaceId,accountId,kind}=req.context;
    const sent=req.body.outcome==='verified_sent';
    if (!req.body.reference.trim()) throw invalid('请提供核验凭据编号。');
    const item=await row(tx,`UPDATE ops_deliveries SET state=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2
      AND (NOT $4::boolean OR actor_id<>$5) AND `+pending+' RETURNING id,kind,target_id,state',
    [workspaceId,req.params.id,sent?'sent':'absent',kind==='enterprise',accountId]);
    if (!item) throw conflict();
    if (item.kind==='invite') {
      await tx.query(`UPDATE ops_invites SET status=CASE WHEN $3 THEN 'sent' ELSE 'pending' END,
        sent_at=CASE WHEN $3 THEN now() ELSE NULL END,updated_at=now()
        WHERE workspace_id=$1 AND id=$2 AND status='sending'`,[workspaceId,item.target_id,sent]);
    } else if (sent) {
      await tx.query('UPDATE ops_reviews SET '+(item.kind==='reply'?'reply_status=1':'is_reported=true')+
        ',updated_at=now() WHERE workspace_id=$1 AND id=$2',[workspaceId,item.target_id]);
    }
    await changed(tx,req,item.id,item.kind,item.target_id,'reconciled',
      {outcome:req.body.outcome,referenceHash:createHash('sha256').update(req.body.reference.trim()).digest('hex')});
    return {id:item.id,state:item.state};
  }));
}
