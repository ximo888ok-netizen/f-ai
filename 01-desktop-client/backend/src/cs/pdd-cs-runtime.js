import {
  backfillCsMsgId, findRecentCsOutbound, getCsConversation, insertRiskLog,
  isDuplicateCsMsg, listActiveHandoffs, recordCsMessage, setConversationHandoff,
} from './cs-message-store.js';
import { distillHumanMemory, listCsRules } from './cs-ops-store.js';
import { AiGate, RiskControl, createReplyEngine } from './cs-reply-engine.js';
import { getCsShop, markCsShopStatus, readCsShopCredentials } from './cs-shop-store.js';
import { createPddCsChannel } from './pdd-channel.js';
import { createPddCustomerAgent } from './pdd-cs-agent.js';
import { PddOrderAndProductApi, PddSendMessage } from './pdd-cs-api.js';
import { PddHttpClient } from './pdd-http.js';
import { runLiveReply } from './cs-live-reply.js';

const HANDOFF_REPLY = '已为您转接人工客服，请稍候，店主看到后会第一时间处理。';
const OVERLOAD_ACK_TEXT = '您的消息已收到，当前咨询人数较多，请稍候片刻。';
const TRANSFER_REGEX = /^(?:转人工|找人工|人工客服|真人客服|我要人工)$|请转人工|转接人工/;
const HUMAN_TOUCH_MS = 10 * 60_000;
const HANDOFF_TTL_MS = 24 * 60 * 60_000;

export function createPddCsRuntime({
  db, vault, providers, fetchImpl = globalThis.fetch, wsFactory,
  channelFactory = createPddCsChannel, riskControl = new RiskControl(), aiGate = new AiGate(),
}) {
  const activeShops = new Map();
  const serialQueues = new Map();
  const humanTouchedAt = new Map();
  const handoffs = new Map();
  const overloadAckAt = new Map();

  function sessionKey(shopId, uid) { return `${shopId}:${uid}`; }

  function enqueue(shopId, uid, fn) {
    const key = sessionKey(shopId, uid);
    const prev = serialQueues.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    serialQueues.set(key, next);
    const cleanup = () => { if (serialQueues.get(key) === next) serialQueues.delete(key); };
    next.then(cleanup,cleanup);
    return next;
  }

  async function enterHandoff(workspaceId, shopId, customerUid, reason) {
    const key = sessionKey(shopId, customerUid);
    if (handoffs.has(key)) return false;
    const at = new Date().toISOString();
    handoffs.set(key, { reason, at });
    await setConversationHandoff(db, workspaceId, shopId, customerUid, { active: true, reason });
    await insertRiskLog(db, workspaceId, shopId, 'transfer', `转人工接管：${reason}`, JSON.stringify({ customerUid }));
    return true;
  }

  async function endHandoff(workspaceId, shopId, customerUid) {
    const key = sessionKey(shopId, customerUid);
    handoffs.delete(key);
    humanTouchedAt.delete(key);
    return setConversationHandoff(db, workspaceId, shopId, customerUid, { active: false });
  }

  async function isHumanHandled(workspaceId, shopId, customerUid, conv) {
    const key = sessionKey(shopId, customerUid);
    const local = handoffs.get(key) ?? (conv?.handoffActive ? { reason: conv.handoffReason, at: conv.handoffAt } : null);
    if (local) {
      const ts = local.at ? Date.parse(local.at) : NaN;
      if (Number.isFinite(ts) && Date.now() - ts >= HANDOFF_TTL_MS) {
        await endHandoff(workspaceId, shopId, customerUid);
        await insertRiskLog(db, workspaceId, shopId, 'transfer', '人工接管超时自动结束', JSON.stringify({ customerUid }));
      } else {
        handoffs.set(key, local);
        return true;
      }
    }
    const touched = humanTouchedAt.get(key);
    return touched !== undefined && Date.now() - touched < HUMAN_TOUCH_MS;
  }

  function buildShopApis(workspaceId, shopId, shop, creds) {
    const existing = activeShops.get(shopId);
    if (existing) return existing;
    const client = new PddHttpClient({ shopId, userId: shop.platformUserId, cookies: creds.cookiesMap, fetchImpl });
    return {
      workspaceId, shop, client,
      sender: creds.count ? new PddSendMessage(client) : null,
      orderApi: creds.count ? new PddOrderAndProductApi(client) : null,
      productApi: creds.count ? new PddOrderAndProductApi(client) : null,
    };
  }

  const engineCache = new Map();
  function engineFor(workspaceId) {
    if (engineCache.has(workspaceId)) return engineCache.get(workspaceId);
    const agent = createPddCustomerAgent({
      db, providers,
      depsFor(shopId, customerUid) {
        const entry = activeShops.get(shopId);
        return {
          workspaceId,
          shopName: entry?.shop?.shopName ?? '',
          modelId: entry?.shop?.settings?.modelId,
          systemPrompt: entry?.shop?.settings?.systemPrompt ?? '',
          sender: entry?.sender ?? null,
          orderApi: entry?.orderApi ?? null,
          productApi: entry?.productApi ?? null,
          handoff: reason => enterHandoff(workspaceId, shopId, customerUid, reason),
        };
      },
    });
    const engine = createReplyEngine({
      db, workspaceId, riskControl, aiGate, agent,
      onRiskLog: (ctx, reason) => insertRiskLog(db, workspaceId, ctx.shopId, 'risk_limit', reason, ctx.senderId),
      onAiFallback: ctx => insertRiskLog(db, workspaceId, ctx.shopId, 'ai_fallback', 'AI 回复失败，请人工核实'),
    });
    engineCache.set(workspaceId, engine);
    return engine;
  }

  async function deliverText(workspaceId, shopId, customerUid, text, repliedBy) {
    const entry = activeShops.get(shopId);
    if (!entry?.sender || entry.shop.settings?.serviceMode==='assist') return;
    const sent = await entry.sender.sendText(customerUid, text).catch(() => null);
    if (!sent?.success) return insertRiskLog(db,workspaceId,shopId,'cs_unconfirmed','未收到平台发送确认');
    return recordCsMessage(db, {
      workspaceId, shopId, platform: 'pdd', customerUid,
      direction: 'out', msgType: 'text', content: text, repliedBy,
    });
  }

  async function processIncoming(workspaceId, shopId, msg) {
    const customerUid = String(msg.fromUid ?? '').trim();
    if (!customerUid) return null;
    return enqueue(shopId, customerUid, async () => {
      const authority = activeShops.get(shopId)?.authorized;
      if (authority && !await authority()) return {skipped:'revoked'};
      if (msg.msgId && await isDuplicateCsMsg(db, shopId, msg.msgId)) return { skipped: 'duplicate' };
      const content = String(msg.content ?? '').trim();
      if (!content && !msg.mediaUrl) return { skipped: 'empty' };

      const shop = await getCsShop(db, workspaceId, shopId);
      const record = await recordCsMessage(db, {
        workspaceId, shopId, platform: 'pdd', customerUid, customerName: msg.nickname ?? '',
        goodsRef:msg.productId,skuRef:msg.skuId,
        msgId: msg.msgId ?? '', direction: 'in', msgType: msg.kind ?? 'text',
        content: content || '[媒体消息]', rawContent: msg.rawContent ?? '', mediaUrl: msg.mediaUrl ?? '',
      });

      if (!record.inserted) return {skipped:'duplicate'};
      const {conversation} = record;
      const rules = (await listCsRules(db, workspaceId, { shopId })).filter(r => r.enabled);
      const handoffHit = rules.find(r => ['transfer', 'handoff'].includes(r.ruleType) && r.pattern && content.includes(r.pattern));
      const transferReason = TRANSFER_REGEX.test(content) ? '客户主动要求转人工'
        : handoffHit ? `命中转人工规则：${handoffHit.pattern}` : '';
      if (transferReason) {
        if (await enterHandoff(workspaceId, shopId, customerUid, transferReason)) {
          await deliverText(workspaceId, shopId, customerUid, HANDOFF_REPLY, 'handoff');
        }
        return { decision: { shouldReply: true, level: 'handoff', content: HANDOFF_REPLY } };
      }

      if (await isHumanHandled(workspaceId, shopId, customerUid, conversation)) {
        return { decision: { shouldReply: false, level: 'human', reason: '人工接管中' } };
      }

      const active = activeShops.get(shopId);
      if (active) active.shop = shop;
      else activeShops.set(shopId, { workspaceId, shop, sender: null, orderApi: null, productApi: null, channel: null });

      const decision = await runLiveReply({
        db,workspaceId,shop,record,engine:engineFor(workspaceId),authorized:authority,
        active:()=>!!active?.sender && activeShops.get(shopId)===active,
        handoff:reason=>enterHandoff(workspaceId,shopId,customerUid,reason),
        send:async text=>({confirmed:(await active.sender.sendText(customerUid,text))?.success===true}),
      });

      if (decision.level === 'risk') {
        const ackKey = sessionKey(shopId, customerUid);
        const lastAck = overloadAckAt.get(ackKey) ?? 0;
        if (Date.now() - lastAck >= 60_000) {
          overloadAckAt.set(ackKey, Date.now());
          await deliverText(workspaceId, shopId, customerUid, OVERLOAD_ACK_TEXT, 'default');
        }
        return { decision };
      }
      return { decision };
    });
  }

  async function handleSelfMessage(workspaceId, shopId, msg) {
    const customerUid = String(msg.toUid ?? '').trim();
    if (!customerUid) return;
    if (msg.msgId && await isDuplicateCsMsg(db, shopId, msg.msgId)) return;
    const echo = await findRecentCsOutbound(db, shopId, customerUid, msg.content);
    if (echo) {
      if (msg.msgId) await backfillCsMsgId(db, echo.id, msg.msgId);
      if (echo.repliedBy === 'manual') humanTouchedAt.set(sessionKey(shopId, customerUid), Date.now());
      return;
    }
    humanTouchedAt.set(sessionKey(shopId, customerUid), Date.now());
    await recordCsMessage(db, {
      workspaceId, shopId, platform: 'pdd', customerUid, msgId: msg.msgId ?? '',
      direction: 'out', msgType: msg.kind === 'unknown' ? 'text' : (msg.kind ?? 'text'),
      content: msg.content, rawContent: msg.rawContent ?? '', repliedBy: 'manual',
    });
    const handoff = handoffs.get(sessionKey(shopId, customerUid));
    if (handoff) await distillHumanMemory(db, workspaceId, shopId, customerUid, handoff.reason, handoff.at).catch(() => null);
  }

  async function startShop(workspaceId, shopId, authorized) {
    const shop = await getCsShop(db, workspaceId, shopId);
    if (shop.platform !== 'pdd') throw new Error('该店铺不是拼多多平台');
    const creds = await readCsShopCredentials(db, vault, workspaceId, shopId);
    if (!creds.count) throw new Error('该店铺尚未登录或导入 Cookie');
    const existing = activeShops.get(shopId);
    if (existing?.channel) return { ...existing.channel.getStatus(), aiGate: aiGate.stats() };

    const client = new PddHttpClient({
      shopId, userId: shop.platformUserId, cookies: creds.cookiesMap, fetchImpl,
      onSessionExpired: async () => {
        await markCsShopStatus(db, workspaceId, shopId, { status: 'expired', lastError: '拼多多会话已过期（43001），请重新登录' });
        return false;
      },
    });
    const api = new PddOrderAndProductApi(client);
    const sender = new PddSendMessage(client);
    const channel = channelFactory({
      shopId, platformShopId: shop.platformShopId, platformUserId: shop.platformUserId, client, db,
      wsFactory, fetchImpl,
      onCustomerMessage: m => processIncoming(workspaceId, shopId, m),
      onSelfMessage: m => handleSelfMessage(workspaceId, shopId, m),
    });
    activeShops.set(shopId, { workspaceId, shop, client, sender, orderApi: api, productApi: api, channel, authorized });
    const status = await channel.start();
    return { ...status, aiGate: aiGate.stats() };
  }

  async function stopShop(workspaceId, shopId) {
    await getCsShop(db, workspaceId, shopId);
    const entry = activeShops.get(shopId);
    activeShops.delete(shopId);
    if (entry?.channel) await entry.channel.stop();
    return { shopId, platform: 'pdd', state: 'stopped', aiGate: aiGate.stats() };
  }

  async function getShopStatus(workspaceId, shopId) {
    await getCsShop(db, workspaceId, shopId);
    const entry = activeShops.get(shopId);
    const activeHandoffs = await listActiveHandoffs(db, workspaceId, shopId);
    const base = entry?.channel ? entry.channel.getStatus() : { shopId, platform: 'pdd', state: 'stopped', lastError: '', lastSyncSuccessAt: 0 };
    return { ...base, activeHandoffs: activeHandoffs.length, aiGate: aiGate.stats() };
  }

  async function sendManualReply(workspaceId, conversationId, { content, kind = 'text', imageUrl = '', goodsId = '' }) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    const shop = await getCsShop(db, workspaceId, conv.shopId);
    if (!conv.handoffActive) await enterHandoff(workspaceId,conv.shopId,conv.customerUid,'工作台人工回复');
    let delivered = false;
    if (shop.platform === 'pdd') {
      const entry = activeShops.get(conv.shopId);
      let sender = entry?.sender ?? null;
      if (!sender) {
        const creds = await readCsShopCredentials(db, vault, workspaceId, conv.shopId);
        if (creds.count) sender = buildShopApis(workspaceId, conv.shopId, shop, creds).sender;
      }
      if (sender) {
        const r = kind === 'image' && imageUrl ? await sender.sendImage(conv.customerUid, imageUrl)
          : kind === 'goods' && goodsId ? await sender.sendMallGoodsCard(conv.customerUid, goodsId)
            : await sender.sendText(conv.customerUid, content);
        delivered = Boolean(r?.success);
      }
    }
    if (!delivered) {
      await insertRiskLog(db,workspaceId,conv.shopId,'cs_unconfirmed','人工回复未收到平台确认');
      return {delivered:false,message:null,distilled:null};
    }
    const key = sessionKey(conv.shopId, conv.customerUid);
    humanTouchedAt.set(key, Date.now());
    const text = kind === 'goods' ? `[商品卡片:${goodsId}] ${content || ''}`.trim() : content;
    const saved = await recordCsMessage(db, {
      workspaceId, shopId: conv.shopId, platform: conv.platform, customerUid: conv.customerUid,
      conversationKey: conv.conversationKey, direction: 'out', msgType: kind, content: text, mediaUrl: imageUrl, repliedBy: 'manual',
    });
    const handoff = handoffs.get(key) ?? (conv.handoffActive ? { reason: conv.handoffReason, at: conv.handoffAt } : null);
    let distilled = null;
    if (handoff?.at) {
      distilled = await distillHumanMemory(db, workspaceId, conv.shopId, conv.customerUid, handoff.reason || '人工回复示范', new Date(handoff.at).toISOString());
    }
    return { message: saved.message, delivered, distilled };
  }

  async function toggleHandoff(workspaceId, conversationId, active, reason = '店主手动切换') {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    const updated = active
      ? (await enterHandoff(workspaceId, conv.shopId, conv.customerUid, reason), await getCsConversation(db, workspaceId, conversationId))
      : await endHandoff(workspaceId, conv.shopId, conv.customerUid);
    return updated;
  }

  async function closeAll() {
    await Promise.all([...activeShops.values()].map(e => e.channel?.stop().catch(() => {})));
    activeShops.clear();
  }

  return { startShop, stopShop, getShopStatus, processIncoming, handleSelfMessage, sendManualReply, toggleHandoff, closeAll };
}
