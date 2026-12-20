import { row } from '../db.js';
import { insertRiskLog, recordCsMessage } from './cs-message-store.js';
import { resolveReply, unsafeAnswer } from './cs-answer-policy.js';
import { CUSTOMER_HANDOFF_REPLY } from './cs-handoff-state.js';

const handoffNotice = '这条咨询需要进一步核实，已转交人工客服。';
const stale = {shouldReply:false,level:'superseded'};

async function permitted(db,workspaceId,shop,turn,controlRevision,claim,afterHandoff=false) {
  const scope = `SELECT s.settings->>'serviceMode' AS mode
    FROM cs_conversations c JOIN cs_shops s ON s.workspace_id=c.workspace_id AND s.id=c.shop_id
    WHERE c.workspace_id=$1 AND c.shop_id=$2 AND c.id=$3 AND c.customer_uid=$4
      AND c.handoff_active=$9 AND c.control_revision=$5 AND s.platform=$6 AND s.account_role='cs'
      AND s.status='logged_in' AND s.ai_enabled=$7
      AND EXISTS (SELECT 1 FROM cs_messages m WHERE m.conversation_id=c.id AND m.id=$8 AND m.direction='in'
        AND m.reply_state ${afterHandoff ? "='sending'" : 'IS NULL'})
      AND NOT EXISTS (SELECT 1 FROM cs_messages m WHERE m.conversation_id=c.id AND m.id>$8)
      AND NOT EXISTS (SELECT 1 FROM plugin_settings p WHERE p.workspace_id=c.workspace_id
        AND p.plugin_id='customer-service' AND (NOT p.enabled OR p.platform_disabled))`;
  // Persist the claim before network I/O. A crash leaves an observable, unresolved
  // delivery for an operator to reconcile, never a background retry to the buyer.
  const statement = claim ? `WITH eligible AS (${scope} FOR UPDATE OF c)
    UPDATE cs_messages SET reply_started_at=now(),
      reply_state=CASE WHEN eligible.mode='assist' THEN 'assisted' ELSE 'sending' END
    FROM eligible WHERE workspace_id=$1 AND id=$8 AND reply_state IS NULL RETURNING eligible.mode` : scope;
  const revision = afterHandoff ? String(BigInt(controlRevision)+1n) : controlRevision;
  return row(db,statement,
    [workspaceId,shop.id,turn.conversationId,turn.customerUid,revision,shop.platform,shop.aiEnabled,turn.id,afterHandoff]);
}

export async function runLiveReply({db,workspaceId,shop,record,engine,send,active,handoff,handoffReason,authorized = async()=>true}) {
  if (!record?.inserted || !record.message) return stale;
  const {message:turn,conversation} = record;
  if (turn.workspaceId!==workspaceId || turn.shopId!==shop.id || shop.workspaceId!==workspaceId || turn.direction!=='in') return stale;
  // A buyer can still request a human even when the automated channel is off.
  // Keep that request visible to agents without creating a fictitious outbound message.
  if (!active() || !shop.aiEnabled) {
    if (!handoffReason || conversation.handoffActive || !await authorized()) return stale;
    await handoff(handoffReason);
    return {shouldReply:false,level:'handoff',reason:handoffReason};
  }
  if (!handoffReason && turn.goodsRef && ['goods_spec','goods_inquiry','card'].includes(turn.msgType) &&
      /^(?:商品:|ID:|\[商品卡片)/u.test(turn.content)) return {shouldReply:false,level:'reference'};
  const check = (claim,afterHandoff) => permitted(db,workspaceId,shop,turn,conversation.controlRevision,claim,afterHandoff);
  if (!await authorized() || !await check()) return stale;
  const log = (code,reason) => insertRiskLog(db,workspaceId,shop.id,code,reason,JSON.stringify({messageId:turn.id}));
  const resolve = () => resolveReply(db,workspaceId,shop,turn);
  let decision;
  try {
    decision = handoffReason ? {shouldReply:true,level:'handoff',content:CUSTOMER_HANDOFF_REPLY,reason:handoffReason} : await engine.process({
      shopId:shop.id,senderId:turn.customerUid,content:turn.content,kind:turn.msgType,
      mediaUrl:turn.mediaUrl,productId:turn.goodsRef,skuId:turn.skuRef,
      aiEnabled:shop.aiEnabled,shopSettings:shop.settings,resolve,
    });
    if (decision.shouldReply && (unsafeAnswer(decision.content) || decision.content.length>500)) {
      decision = {blocked:'cs_high_risk'};
    } else if (decision.source || decision.order) {
      // Detect edits, product changes, revoked roles, newly conflicting rules and expired documents.
      const fresh = await resolve();
      if (decision.order ? !fresh.order : (fresh.text!==decision.content ||
        JSON.stringify(fresh.source)!==JSON.stringify(decision.source))) decision = {blocked:'cs_scope_changed'};
    }
  } catch {
    decision = {blocked:'cs_unavailable'};
  }
  if (!decision.shouldReply && !decision.blocked) return decision;
  if (!await authorized()) return stale;
  const state = active() && await check(true);
  if (!state || !active()) return stale;
  if (handoffReason || decision.blocked) {
    if (decision.blocked) {
      await log(decision.blocked,'需人工核对，未发送原答复');
      decision = {shouldReply:true,level:'handoff',content:handoffNotice,reason:decision.blocked};
    }
    const entered = await handoff(handoffReason || '客服核查 '+decision.reason);
    if (state.mode!=='assist') {
      // Handoff advances the control revision once. Any intervening operator action,
      // new message, permission loss or mode change must prevent the automatic notice.
      const fresh = entered && active() && await authorized() && await check(false,true);
      if (!fresh || fresh.mode==='assist' || !active()) {
        await db.query(`UPDATE cs_messages SET reply_state=$3,reply_started_at=CASE WHEN $3='assisted' THEN reply_started_at END
          WHERE workspace_id=$1 AND id=$2 AND reply_state='sending'`,
        [workspaceId,turn.id,fresh?.mode==='assist'?'assisted':null]);
        return stale;
      }
    }
  }
  if (state.mode==='assist') {
    await log('assist_draft','辅助模式，人工确认后发送');
    return {...decision,shouldReply:false};
  }
  if (!active()) return stale;
  let receipt;
  try { receipt = await send(decision.content); } catch { /* delivery is uncertain */ }
  if (!receipt?.confirmed) {
    await db.query("UPDATE cs_messages SET reply_state='unconfirmed' WHERE workspace_id=$1 AND id=$2 AND reply_state='sending'",[workspaceId,turn.id]);
    await log('cs_unconfirmed','未收到平台发送确认，暂停自动回复并转人工核对');
    if (decision.level!=='handoff') await handoff('发送状态不确定，请先核对平台记录');
    return {shouldReply:false,level:'unconfirmed'};
  }
  await recordCsMessage(db,{
    workspaceId,shopId:shop.id,platform:shop.platform,customerUid:turn.customerUid,
    conversationKey:conversation.conversationKey,msgId:receipt.id||'',direction:'out',msgType:'text',
    content:decision.content,repliedBy:decision.level,answerSource:decision.source,replyTo:turn.id,
  });
  return decision;
}
