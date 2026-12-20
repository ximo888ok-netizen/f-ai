import { createHash, randomUUID } from 'node:crypto';
import { row, rows } from '../db.js';
import { ApiError, choice, integer, invalid, notFound, object, route, text, uuid } from '../http.js';
import { lockPlugin } from '../plugin-policy.js';
import { getManualMessage, insertRiskLog } from './cs-message-store.js';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pending = "(state='unconfirmed' OR (state='sending' AND started_at<now()-interval '2 minutes'))";
const blocked = () => new ApiError(409,'CS_MANUAL_PENDING','本会话有正在发送或未确认的消息，请先核对发送记录。');
const uncertain = () => new ApiError(409,'CS_MANUAL_UNCONFIRMED','未获得明确回执，请先核对平台记录，禁止自动重发。');

function requestData(req) {
  const header = req.headers['idempotency-key'];
  const { requestId, kind = 'text', content, imageUrl = '', goodsId = '' } = req.body;
  const key = header ?? requestId;
  if ((header != null && requestId != null && header !== requestId) ||
      (key != null && !/^[A-Za-z0-9._:-]{1,128}$/.test(key))) throw invalid('发送请求编号无效或不一致。');
  const target = (kind === 'image' ? imageUrl : kind === 'goods' ? goodsId : content).trim();
  if (!target) throw invalid('请填写发送内容、图片地址或商品编号。');
  const body = {kind, content, imageUrl:kind==='image'?target:'', goodsId:kind==='goods'?target:''};
  return {body, keyHash:key ? digest(key) : null, fingerprint:digest([kind,target])};
}

async function currentTurn(tx,workspaceId,conversationId) {
  const current = await row(tx,`SELECT COALESCE(max(id),0)::text AS id,
    bool_or(reply_state IN ('sending','unconfirmed')) AS pending
    FROM cs_messages WHERE workspace_id=$1 AND conversation_id=$2 AND direction='in'`,
  [workspaceId,conversationId]);
  if (current.pending) throw blocked();
  return current.id;
}

async function claim(db,context,conversationId,{body,keyHash,fingerprint}) {
  const {workspaceId,accountId} = context;
  return db.transaction(async tx => {
    await row(tx,'SELECT id FROM workspaces WHERE id=$1 FOR SHARE',[workspaceId]);
    if (await row(tx,'SELECT 1 FROM workspace_database_routes WHERE workspace_id=$1',[workspaceId])) throw blocked();
    // Match the automatic sender's conversation lock. The next statement sees
    // claims that committed while we were waiting on that lock.
    const conv = await row(tx,`SELECT c.shop_id,c.platform,c.customer_uid,c.conversation_key,s.account_role,s.status
      FROM cs_conversations c JOIN cs_shops s ON s.workspace_id=c.workspace_id AND s.id=c.shop_id AND s.platform=c.platform
      WHERE c.workspace_id=$1 AND c.id=$2 FOR UPDATE OF c`,[workspaceId,conversationId]);
    if (!conv) throw notFound('CS conversation');
    if (body.kind !== 'text' && conv.platform !== 'pdd') throw invalid('当前平台仅支持文本回复。');
    const previous = keyHash && await row(tx,`SELECT id,conversation_id,fingerprint,state,message_id::text
      FROM cs_manual_deliveries WHERE workspace_id=$1 AND key_hash=$2`,[workspaceId,keyHash]);
    if (previous) {
      if (previous.conversation_id !== conversationId || previous.fingerprint !== fingerprint) {
        throw new ApiError(409,'CS_MANUAL_KEY_CONFLICT','该请求编号已用于其他会话或消息。');
      }
      if (previous.state === 'verified_absent') {
        throw new ApiError(409,'CS_MANUAL_KEY_CLOSED','已核对未发送，若要重新发送请使用新的请求编号。');
      }
      if (previous.state === 'sending' || previous.state === 'unconfirmed') throw blocked();
      return {previous};
    }
    const turnId = await currentTurn(tx,workspaceId,conversationId);
    const recent = await row(tx,`SELECT id,state,message_id::text FROM cs_manual_deliveries
      WHERE workspace_id=$1 AND conversation_id=$2 AND turn_id=$3 AND fingerprint=$4
        AND state IN ('confirmed','verified_sent') AND updated_at>=now()-interval '30 seconds'
      ORDER BY updated_at DESC LIMIT 1`,[workspaceId,conversationId,turnId,fingerprint]);
    if (recent && keyHash) throw new ApiError(409,'CS_MANUAL_DUPLICATE','本轮刚刚发送过相同消息，请先查看会话。');
    if (recent) return {previous:recent};
    if (conv.account_role!=='cs' || conv.status!=='logged_in' || !conv.customer_uid || !conv.conversation_key) {
      throw new ApiError(409,'CS_SHOP_INACTIVE','请先验证当前客服账号及会话。');
    }
    const id = randomUUID();
    const claimed = await row(tx,`INSERT INTO cs_manual_deliveries
      (id,workspace_id,shop_id,conversation_id,requested_by,turn_id,key_hash,fingerprint,pending_body,state)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'sending') ON CONFLICT DO NOTHING RETURNING id`,
    [id,workspaceId,conv.shop_id,conversationId,accountId,turnId,keyHash,fingerprint,JSON.stringify(body)]);
    if (!claimed) throw blocked();
    await tx.query('UPDATE cs_conversations SET control_revision=control_revision+1 WHERE workspace_id=$1 AND id=$2',
      [workspaceId,conversationId]);
    return {id,conv,turnId};
  });
}

export async function sendManual(app,db,runtime,req) {
  const {workspaceId,accountId} = req.context;
  const conversationId = req.params.id.toLowerCase();
  const input = requestData(req);
  const {id,conv,turnId,previous} = await claim(db,req.context,conversationId,input);
  if (previous) {
    const message = previous.message_id ? await getManualMessage(db,workspaceId,conversationId,previous.message_id) : null;
    return {delivered:true,message,distilled:null,deliveryId:previous.id,deliveryState:previous.state,replayed:true};
  }

  let attempted = false;
  // A failed login, SDK preparation or authorization check has no external
  // effect. Only cross the no-retry boundary immediately before transmission.
  const beforeSend = async () => {
    if (attempted) throw blocked();
    await app.workspaceDatabaseRouter.withMemberEligibility(async (tx,eligible) => {
      if (!await eligible(workspaceId,[accountId],'owner','customer-service') &&
          !await eligible(workspaceId,[accountId],'admin','customer-service')) throw blocked();
      await lockPlugin(tx,workspaceId,'customer-service');
      const target = await row(tx,`SELECT c.id FROM cs_conversations c
        JOIN cs_shops s ON s.id=c.shop_id AND s.workspace_id=c.workspace_id AND s.platform=c.platform
        WHERE c.workspace_id=$1 AND c.id=$2 AND c.shop_id=$3 AND c.customer_uid=$4 AND c.conversation_key=$5
          AND c.handoff_active AND s.status='logged_in' AND s.account_role='cs' FOR UPDATE OF c`,
      [workspaceId,conversationId,conv.shop_id,conv.customer_uid,conv.conversation_key]);
      if (!target || turnId!==await currentTurn(tx,workspaceId,conversationId)) {
        throw new ApiError(409,'CS_MANUAL_STALE','会话或消息已更新，请刷新后再发送。');
      }
      if (!await row(tx,`UPDATE cs_manual_deliveries SET started_at=now(),updated_at=now()
        WHERE workspace_id=$1 AND id=$2 AND state='sending' RETURNING id`,[workspaceId,id])) throw blocked();
    });
    attempted = true;
    return id;
  };
  try {
    const result = await runtime.sendManualReply(workspaceId,conversationId,input.body,beforeSend);
    const message = result?.message;
    if (!attempted) throw new ApiError(409,'CS_MANUAL_NOT_SENT','发送通道未就绪，消息未发送。');
    if (result?.delivered!==true || !message?.id || message.conversationId!==conversationId ||
        message.workspaceId!==workspaceId || message.shopId!==conv.shop_id || message.customerUid!==conv.customer_uid ||
        message.direction!=='out' || message.repliedBy!=='manual') throw uncertain();
    return {...result,deliveryId:id,deliveryState:'confirmed',replayed:false};
  } catch (err) {
    if (!attempted) {
      await db.query("DELETE FROM cs_manual_deliveries WHERE workspace_id=$1 AND id=$2 AND state='sending'",[workspaceId,id]);
      if (err instanceof ApiError) throw err;
      throw new ApiError(409,'CS_MANUAL_NOT_SENT','发送通道未就绪，消息未发送。');
    }
    await db.transaction(async tx => {
      const item = await row(tx,`UPDATE cs_manual_deliveries SET state='unconfirmed',updated_at=now()
        WHERE workspace_id=$1 AND id=$2 AND state='sending' RETURNING id`,[workspaceId,id]);
      if (item) await insertRiskLog(tx,workspaceId,conv.shop_id,'cs_unconfirmed','人工回复待核对',
        JSON.stringify({deliveryId:id,accountId,conversationId}));
    });
    throw uncertain();
  }
}

export function registerManualReconciliation(app,db,common) {
  route(app,'GET','/v1/cs/quality/manual-reconciliation',{
    ...common,querystring:object({shopId:uuid,limit:integer(1,100)},[]),
  },async req=>({
    items:await rows(db,`SELECT id,shop_id AS "shopId",conversation_id AS "conversationId",requested_by AS "requestedBy",
      turn_id::text AS "turnId",pending_body AS message,started_at AS "startedAt",state FROM cs_manual_deliveries
      WHERE workspace_id=$1 AND ($2::uuid IS NULL OR shop_id=$2) AND ${pending} ORDER BY started_at,id LIMIT $3`,
    [req.context.workspaceId,req.query.shopId??null,req.query.limit??50]),
  }));
  route(app,'PUT','/v1/cs/manual-deliveries/:id/reconciliation',{
    ...common,params:object({id:uuid}),body:object({outcome:choice('verified_sent','verified_absent'),reference:text(128)}),
  },async req=>db.transaction(async tx=>{
    const {workspaceId,accountId} = req.context;
    const {outcome,reference} = req.body;
    if (!reference.trim()) throw invalid('请填写平台核对凭据。');
    const item = await row(tx,`UPDATE cs_manual_deliveries SET state=$3,pending_body=NULL,updated_at=now()
      WHERE workspace_id=$1 AND id=$2 AND ${pending} RETURNING id,shop_id AS "shopId"`,[workspaceId,req.params.id,outcome]);
    if (!item) throw notFound('Pending manual delivery');
    await insertRiskLog(tx,workspaceId,item.shopId,'cs_manual_reconciled','人工回复已核对',
      JSON.stringify({deliveryId:item.id,accountId,outcome,referenceHash:digest(reference.trim())}));
    return {id:item.id,outcome};
  }));
}
