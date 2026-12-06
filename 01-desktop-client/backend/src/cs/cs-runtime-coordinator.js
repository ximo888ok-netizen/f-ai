import { invokeCsChat, sanitizeModelReply } from './cs-llm-bridge.js';
import { getCsConversation, listCsMessages, listRiskLogs } from './cs-message-store.js';
import { searchAgentMemories, searchCsKnowledge } from './cs-ops-store.js';
import { getCsShop, listCsShops } from './cs-shop-store.js';

export function createCsRuntimeCoordinator({ db, providers, pdd, douyin, qianniu }) {
  const byPlatform = { pdd, douyin, qianniu };

  function pickRuntime(platform) {
    const rt = byPlatform[platform];
    if (!rt) throw new Error(`不支持的客服平台：${platform}`);
    return rt;
  }

  async function draftPddReply(workspaceId, conv, shop) {
    const [turns, memories, kbHits] = await Promise.all([
      listCsMessages(db, workspaceId, conv.id, 16),
      searchAgentMemories(db, workspaceId, conv.shopId, '', 4),
      searchCsKnowledge(db, workspaceId, { shopId: conv.shopId, platform: 'pdd', limit: 6 }),
    ]);
    const latest = [...turns].reverse().find(m => m.direction === 'in');
    if (!latest) throw new Error('当前会话没有可回复的买家消息');
    const kbText = kbHits.map(k => `【${k.title}】${k.content}`).join('\n');
    const memText = memories.map(m => `问：${m.customerQuestion} -> 答：${m.humanReply}`).join('\n');
    const messages = [
      {
        role: 'system',
        content: [
          `你是「${shop.shopName || '本店'}」的拼多多客服助手，请结合会话历史与店铺知识为客服人员拟写可直接发送的买家回复草稿。`,
          kbText ? `【店铺知识库】\n${kbText}` : '',
          memText ? `【人工示范】\n${memText}` : '',
        ].filter(Boolean).join('\n\n'),
      },
      ...turns.filter(t => t.content?.trim()).map(t => ({ role: t.direction === 'in' ? 'user' : 'assistant', content: t.content })),
    ];
    const resp = await invokeCsChat(providers, {
      workspaceId,
      modelId: shop.settings?.modelId,
      messages,
      imageUrls: latest.mediaUrl ? [latest.mediaUrl] : [],
    });
    return { text: sanitizeModelReply(resp.text), handoff: false, model: resp.modelName };
  }

  async function startShop(workspaceId, shopId) {
    const shop = await getCsShop(db, workspaceId, shopId);
    return pickRuntime(shop.platform).startShop(workspaceId, shopId);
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

  async function sendManualReply(workspaceId, conversationId, body) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    return pickRuntime(conv.platform).sendManualReply(workspaceId, conversationId, body);
  }

  async function toggleHandoff(workspaceId, conversationId, active, reason) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    return pickRuntime(conv.platform).toggleHandoff(workspaceId, conversationId, active, reason);
  }

  async function draftReply(workspaceId, conversationId) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    const rt = pickRuntime(conv.platform);
    if (typeof rt.draftReply === 'function') return rt.draftReply(workspaceId, conversationId);
    const shop = await getCsShop(db, workspaceId, conv.shopId);
    return draftPddReply(workspaceId, conv, shop);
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
