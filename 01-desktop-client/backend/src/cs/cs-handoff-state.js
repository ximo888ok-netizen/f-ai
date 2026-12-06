import { insertRiskLog, setConversationHandoff } from './cs-message-store.js';

const DEFAULT_TOUCH_MS = 10 * 60_000;
const DEFAULT_TTL_MS = 24 * 60 * 60_000;

export const CUSTOMER_HANDOFF_REPLY = '已为您转接人工客服，请稍候，店主看到后会第一时间处理。';
export const CUSTOMER_HANDOFF_REGEX = /^(?:请|想|我要|帮我|麻烦|能不能)?(?:联系|转接?|找|叫)?(?:个|一下)?(?:人工|真人)(?:客服|接待)?[。！!？?\s]*$/;

export function createCsHandoffTracker({ db, label, ttlMs = DEFAULT_TTL_MS, touchMs = DEFAULT_TOUCH_MS }) {
  const handoffs = new Map();
  const touchedAt = new Map();
  const skey = (shopId, uid) => `${shopId}:${uid}`;

  async function enter(workspaceId, shopId, customerUid, reason) {
    const key = skey(shopId, customerUid);
    const existed = handoffs.has(key);
    handoffs.set(key, { reason, at: new Date().toISOString() });
    await setConversationHandoff(db, workspaceId, shopId, customerUid, { active: true, reason });
    if (!existed) {
      await insertRiskLog(db, workspaceId, shopId, 'transfer', `${label}转人工：${reason}`, JSON.stringify({ customerUid }));
    }
    return !existed;
  }

  async function end(workspaceId, shopId, customerUid) {
    const key = skey(shopId, customerUid);
    handoffs.delete(key);
    touchedAt.delete(key);
    return setConversationHandoff(db, workspaceId, shopId, customerUid, { active: false });
  }

  async function isHandled(workspaceId, shopId, customerUid, conv) {
    const key = skey(shopId, customerUid);
    const local = handoffs.get(key) ?? (conv?.handoffActive ? { reason: conv.handoffReason, at: conv.handoffAt } : null);
    if (local) {
      const ts = local.at ? Date.parse(local.at) : NaN;
      if (Number.isFinite(ts) && Date.now() - ts >= ttlMs) {
        await end(workspaceId, shopId, customerUid);
      } else {
        handoffs.set(key, local);
        return true;
      }
    }
    const ts = touchedAt.get(key);
    return ts !== undefined && Date.now() - ts < touchMs;
  }

  function markTouched(shopId, customerUid) {
    touchedAt.set(skey(shopId, customerUid), Date.now());
  }

  function getActive(shopId, customerUid) {
    return handoffs.get(skey(shopId, customerUid)) ?? null;
  }

  return { enter, end, isHandled, markTouched, getActive };
}
