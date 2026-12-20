import { safeDraft } from './cs-answer-policy.js';
import { ApiError } from '../http.js';
import { getCsConversation, listCsMessages, listRiskLogs } from './cs-message-store.js';
import { getCsShop, listCsShops } from './cs-shop-store.js';

export function createCsRuntimeCoordinator({ db, providers, pdd, douyin, qianniu }) {
  const byPlatform = { pdd, douyin, qianniu };

  function pickRuntime(platform) {
    const rt = byPlatform[platform];
    if (!rt) throw new Error(`不支持的客服平台：${platform}`);
    return rt;
  }

  async function startShop(workspaceId, shopId, authorized) {
    const shop = await getCsShop(db, workspaceId, shopId);
    return pickRuntime(shop.platform).startShop(workspaceId, shopId, authorized);
  }

  async function stopShop(workspaceId, shopId) {
    const shop = await getCsShop(db, workspaceId, shopId);
    return pickRuntime(shop.platform).stopShop(workspaceId, shopId);
  }

  async function syncShop(workspaceId, shopId) {
    const shop = await getCsShop(db, workspaceId, shopId);
    const rt = pickRuntime(shop.platform);
    if (typeof rt.syncShop === 'function') return rt.syncShop(workspaceId, shopId);
    return { ...(await rt.getShopStatus(workspaceId, shopId)), synced: 0 };
  }

  async function getShopStatus(workspaceId, shopId) {
    const shop = await getCsShop(db, workspaceId, shopId);
    return pickRuntime(shop.platform).getShopStatus(workspaceId, shopId);
  }

  async function listStatuses(workspaceId) {
    const shops = await listCsShops(db, workspaceId);
    return Promise.all(shops.map(s => pickRuntime(s.platform).getShopStatus(workspaceId, s.id)));
  }

  async function sendManualReply(workspaceId, conversationId, body, beforeSend) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    const shop = await getCsShop(db,workspaceId,conv.shopId);
    if (shop.accountRole!=='cs' || shop.platform!==conv.platform || shop.status!=='logged_in') {
      throw new ApiError(409,'CS_SHOP_INACTIVE','请先验证当前客服账号的登录状态。');
    }
    return pickRuntime(conv.platform).sendManualReply(workspaceId, conversationId, body, beforeSend);
  }

  async function toggleHandoff(workspaceId, conversationId, active, reason) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    return pickRuntime(conv.platform).toggleHandoff(workspaceId, conversationId, active, reason);
  }

  async function draftReply(workspaceId, conversationId) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    const shop = await getCsShop(db, workspaceId, conv.shopId);
    const turns = await listCsMessages(db, workspaceId, conv.id, 20);
    const latest = turns.reverse().find(turn=>turn.direction==='in');
    return safeDraft(db,workspaceId,shop,latest);
  }

  async function closeAll() {
    await Promise.all([pdd?.closeAll?.(), douyin?.closeAll?.(), qianniu?.closeAll?.()]);
  }

  return {
    startShop, stopShop, syncShop, getShopStatus, listStatuses,
    sendManualReply, toggleHandoff, draftReply, closeAll,
    listRiskLogs: (workspaceId, opts) => listRiskLogs(db, workspaceId, opts),
  };
}
