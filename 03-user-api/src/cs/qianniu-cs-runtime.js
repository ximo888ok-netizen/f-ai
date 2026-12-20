import { runLiveReply } from './cs-live-reply.js';
import { invokeCsChat, sanitizeModelReply } from './cs-llm-bridge.js';
import { CUSTOMER_HANDOFF_REGEX, CUSTOMER_HANDOFF_REPLY, createCsHandoffTracker } from './cs-handoff-state.js';
import {
  getCsConversation, insertRiskLog, isDuplicateCsMsg, listActiveHandoffs,
  listCsMessages, listRecentCustomerTurns, recordCsMessage,
} from './cs-message-store.js';
import { distillHumanMemory, listCsRules, searchAgentMemories, searchCsKnowledge } from './cs-ops-store.js';
import { AiGate, RiskControl, createReplyEngine } from './cs-reply-engine.js';
import { getCsShop, markCsShopStatus, readCsShopCredentials } from './cs-shop-store.js';
import { createQianniuImClient, extractQianniuPushCids } from './qianniu-im-protocol.js';
import { fetchQianniuSoldOrders } from './qianniu-verify.js';

const QN_TOOLS = [
  { name: 'search_knowledge', description: '查询本店千牛商品与售后知识库。', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'list_recent_orders', description: '查询当前店铺近期千牛已卖出订单，核对买家或商品名。', parameters: { type: 'object', properties: {} } },
  { name: 'hand_off', description: '投诉、赔付、退款或客户要求真人时移交人工处理。', parameters: { type: 'object', properties: { reason: { type: 'string' } } } },
];

export function createQianniuCsRuntime({
  db, vault, providers, fetchImpl = globalThis.fetch, wsFactory, clientFactory,
  pollMs = 15000, riskControl = new RiskControl(), aiGate = new AiGate(),
}) {
  const workers = new Map();
  const engineCache = new Map();
  const tracker = createCsHandoffTracker({ db, label: '千牛' });
  let disposed = false;

  async function runQianniuAgent(workspaceId, shop, customerUid, content, modelId) {
    const [memories, turns] = await Promise.all([
      searchAgentMemories(db, workspaceId, shop.id, content, 4),
      listRecentCustomerTurns(db, workspaceId, shop.id, customerUid, 12),
    ]);
    const memoryBlock = memories.length ? '\n【店主人工示范】\n' + memories.map(m => `问：${m.customerQuestion} -> 答：${m.humanReply}`).join('\n') : '';
    const messages = [
      {
        role: 'system',
        content: [
          `你是「${shop.shopName || '本店'}」的千牛天猫淘宝客服。语气自然礼貌，只依据知识库、店铺订单工具与人工示范回答，不编造价格库存或物流，遇到退款/投诉/人工要求请调用 hand_off。`,
          shop.settings?.systemPrompt ? `【店主自定义接待要求】\n${shop.settings.systemPrompt}` : '',
          memoryBlock,
        ].filter(Boolean).join('\n'),
      },
      ...turns.filter(t => t.content?.trim()).map(t => ({ role: t.direction === 'in' ? 'user' : 'assistant', content: t.content })),
    ];
    if (messages.at(-1)?.role !== 'user') messages.push({ role: 'user', content });

    const w = workers.get(shop.id);
    for (let i = 0; i < 3; i += 1) {
      const resp = await invokeCsChat(providers, { workspaceId, modelId, messages, tools: i < 2 ? QN_TOOLS : [] });
      if (!resp.toolCalls?.length) return { text: sanitizeModelReply(resp.text), model: resp.modelName, handoff: false };
      messages.push({ role: 'assistant', content: resp.text || '', toolCalls: resp.toolCalls });
      for (const call of resp.toolCalls) {
        let args = {};
        try { args = JSON.parse(call.arguments || '{}'); } catch { args = {}; }
        let out;
        if (call.name === 'hand_off') {
          await tracker.enter(workspaceId, shop.id, customerUid, String(args.reason || 'AI 转人工'));
          return { text: '', model: resp.modelName, handoff: true };
        }
        if (call.name === 'search_knowledge') {
          const hits = await searchCsKnowledge(db, workspaceId, { shopId: shop.id, platform: 'qianniu', query: String(args.query || ''), limit: 5 });
          out = hits.length ? hits.map(h => `【${h.title}】${h.content}`).join('\n') : '知识库未命中。';
        } else if (call.name === 'list_recent_orders') {
          const orders = w?.cookieHeader ? await fetchQianniuSoldOrders(w.cookieHeader, { pageSize: 10, rateStatus: 'ALL', fetchImpl }).catch(() => ({ list: [] })) : { list: [] };
          out = orders.list.length ? orders.list : '暂未查到近期订单记录。';
        } else {
          out = '无此工具';
        }
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: JSON.stringify(out) });
      }
    }
    return { text: '', model: '', handoff: false };
  }

  function engineFor(workspaceId) {
    if (engineCache.has(workspaceId)) return engineCache.get(workspaceId);
    const engine = createReplyEngine({
      db, workspaceId, riskControl, aiGate,
      agent: {
        async reply(ctx) {
          const shop = await getCsShop(db, workspaceId, ctx.shopId);
          const res = await runQianniuAgent(workspaceId, shop, ctx.senderId, ctx.content, shop.settings?.modelId);
          return res.text || null;
        },
      },
      onRiskLog: (ctx, reason) => insertRiskLog(db, workspaceId, ctx.shopId, 'risk_limit', reason, ctx.senderId),
      onAiFallback: (ctx, err) => insertRiskLog(db, workspaceId, ctx.shopId, 'ai_fallback', `千牛 AI 失败：${err.message}`, ctx.content ?? ''),
    });
    engineCache.set(workspaceId, engine);
    return engine;
  }

  async function processIncoming(worker, conv, msg) {
    const { workspaceId, shop } = worker;
    const content = String(msg.content ?? '').trim();
    if (!content) return;
    const rules = (await listCsRules(db, workspaceId, { shopId: shop.id })).filter(r => r.enabled);
    const handoffHit = rules.find(r => ['transfer', 'handoff'].includes(r.ruleType) && r.pattern && content.includes(r.pattern));
    if (CUSTOMER_HANDOFF_REGEX.test(content) || handoffHit) {
      const reason = handoffHit ? `命中规则：${handoffHit.pattern}` : '客户主动要求转人工';
      if (await tracker.enter(workspaceId, shop.id, conv.peerUid, reason) && worker.client?.connected) {
        if (!worker.active || shop.settings?.serviceMode==='assist') return;
        const id = await worker.client.sendText(conv.cid, conv.peerUid, CUSTOMER_HANDOFF_REPLY).catch(() => '');
        if (!id) {
          await insertRiskLog(db,workspaceId,shop.id,'cs_unconfirmed','转人工通知未收到平台确认');
          return;
        }
        await recordCsMessage(db, {
          workspaceId, shopId: shop.id, platform: 'qianniu', customerUid: conv.peerUid, conversationKey: conv.cid,
          msgId: id, direction: 'out', msgType: 'text', content: CUSTOMER_HANDOFF_REPLY, repliedBy: 'handoff',
        });
      }
      return;
    }
    const convRow = await db.query('SELECT handoff_active AS "handoffActive", handoff_reason AS "handoffReason", handoff_at AS "handoffAt" FROM cs_conversations WHERE workspace_id=$1 AND shop_id=$2 AND customer_uid=$3 LIMIT 1', [workspaceId, shop.id, conv.peerUid]).then(r => r.rows?.[0] ?? null);
    if (await tracker.isHandled(workspaceId, shop.id, conv.peerUid, convRow)) return;
    await runLiveReply({
      db,workspaceId,shop,record:msg.record,engine:engineFor(workspaceId),authorized:worker.authorized,
      active:()=>worker.active && workers.get(shop.id)===worker && !!worker.client?.connected,
      handoff:reason=>tracker.enter(workspaceId,shop.id,conv.peerUid,reason),
      send:async text=>{
        const id = await worker.client.sendText(conv.cid,conv.peerUid,text);
        return {confirmed:Boolean(id),id};
      },
    });
  }

  async function ensureWorker(workspaceId, shopId) {
    const shop = await getCsShop(db, workspaceId, shopId);
    if (shop.platform !== 'qianniu') throw new Error('该店铺不是千牛平台');
    const creds = await readCsShopCredentials(db, vault, workspaceId, shopId);
    if (!creds.count) throw new Error('千牛尚未登录或导入 Cookie');
    let w = workers.get(shopId);
    if (!w) {
      w = { workspaceId, shop, cookieHeader: creds.cookieHeader, client: null, timer: null, observed: false, active: false, state: 'stopped', lastError: '', lastSyncSuccessAt: 0 };
      workers.set(shopId, w);
    } else { w.shop = shop; w.cookieHeader = creds.cookieHeader; }
    if (!w.client?.connected) {
      const factory = clientFactory ?? (opts => createQianniuImClient(opts));
      w.client = factory({ cookieHeader: creds.cookieHeader, fetchImpl, wsFactory });
      await w.client.connect();
      w.client.onPush(frame => {
        const cids = extractQianniuPushCids(frame);
        if (w.active && cids.length) void syncWorker(w, cids, true).catch(() => {});
      });
      w.client.onDisconnect(reason => { w.lastError = reason; if (w.active) w.state = 'reconnecting'; });
    }
    return w;
  }

  async function syncWorker(w, targetCids = null, triggerReply = false) {
    if (w.active && w.authorized && !await w.authorized()) throw new Error('店铺客服授权失效');
    w.shop = await getCsShop(db, w.workspaceId, w.shop.id);
    const allConvs = await w.client.listConversations(50);
    const list = targetCids?.length ? allConvs.filter(c => targetCids.includes(c.cid)) : allConvs;
    const sellerBare = String(w.client.myUid || '').split('@')[0];
    let synced = 0;
    for (const conv of list) {
      const msgs = await w.client.listMessages(conv.cid, 30);
      const newlyIn = [];
      for (const m of msgs) {
        if (await isDuplicateCsMsg(db, w.shop.id, m.messageId)) continue;
        const dir = m.senderUid.split('@')[0] === sellerBare ? 'out' : 'in';
        const res = await recordCsMessage(db, {
          workspaceId: w.workspaceId, shopId: w.shop.id, platform: 'qianniu',
          customerUid: conv.peerUid, customerName: conv.buyerNick || m.senderNick || '',
          conversationKey: conv.cid, msgId: m.messageId, direction: dir, goodsRef:m.productId, skuRef:m.skuId,
          msgType: m.kind, content: m.content || '[图片]',
          mediaUrl: m.imageUrl || '', ...(dir === 'out' ? { repliedBy: 'manual' } : {}),
        });
        if (res.inserted) {
          synced += 1;
          if (dir === 'in') newlyIn.push({...m,record:res});
          else if (triggerReply && w.observed) {
            tracker.markTouched(w.shop.id, conv.peerUid);
            await tracker.enter(w.workspaceId, w.shop.id, conv.peerUid, '千牛人工客服回复');
            const h = tracker.getActive(w.shop.id, conv.peerUid);
            if (h) await distillHumanMemory(db, w.workspaceId, w.shop.id, conv.peerUid, h.reason, h.at).catch(() => null);
          }
        }
      }
      if (triggerReply && w.observed && newlyIn.length) await processIncoming(w, conv, newlyIn.at(-1));
    }
    w.observed = true; w.state = 'running'; w.lastError = ''; w.lastSyncSuccessAt = Date.now();
    return { synced, state: w.state };
  }

  async function startShop(workspaceId, shopId, authorized) {
    const w = await ensureWorker(workspaceId, shopId);
    w.authorized = authorized;
    w.active = true;
    await syncWorker(w, null, false);
    clearInterval(w.timer);
    w.timer = setInterval(() => {
      if (!disposed && w.active) void ensureWorker(workspaceId, shopId).then(x => syncWorker(x, null, true)).catch(err => {
        w.lastError = err.message;
        w.state = /Cookie 可能已过期/.test(err.message) ? 'login-required' : 'reconnecting';
        if (w.state === 'login-required') void markCsShopStatus(db, workspaceId, shopId, { status: 'expired', lastError: err.message });
      });
    }, pollMs);
    w.timer.unref?.();
    return getShopStatus(workspaceId, shopId);
  }

  async function syncShop(workspaceId, shopId) {
    const w = await ensureWorker(workspaceId, shopId);
    const res = await syncWorker(w, null, false);
    if (!w.active) { w.client?.close(); w.state = 'stopped'; }
    return { shopId, platform: 'qianniu', ...res };
  }

  async function stopShop(workspaceId, shopId) {
    await getCsShop(db, workspaceId, shopId);
    const w = workers.get(shopId);
    if (w) { w.active = false; clearInterval(w.timer); w.client?.close(); workers.delete(shopId); }
    return { shopId, platform: 'qianniu', state: 'stopped', aiGate: aiGate.stats() };
  }

  async function getShopStatus(workspaceId, shopId) {
    await getCsShop(db, workspaceId, shopId);
    const w = workers.get(shopId);
    const activeHandoffs = await listActiveHandoffs(db, workspaceId, shopId);
    return { shopId, platform: 'qianniu', state: w?.state ?? 'stopped', lastError: w?.lastError ?? '', lastSyncSuccessAt: w?.lastSyncSuccessAt ?? 0, activeHandoffs: activeHandoffs.length, aiGate: aiGate.stats() };
  }

  async function sendManualReply(workspaceId, conversationId, { content }) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    const w = await ensureWorker(workspaceId, conv.shopId);
    tracker.markTouched(conv.shopId, conv.customerUid);
    await tracker.enter(workspaceId, conv.shopId, conv.customerUid, '工作台人工回复');
    const id = await w.client.sendText(conv.conversationKey, conv.customerUid, content).catch(()=>'');
    if (!id) {
      await insertRiskLog(db,workspaceId,conv.shopId,'cs_unconfirmed','人工回复未收到平台确认');
      return {delivered:false,message:null};
    }
    const recorded = await recordCsMessage(db, {
      workspaceId, shopId: conv.shopId, platform: 'qianniu', customerUid: conv.customerUid,
      conversationKey: conv.conversationKey, msgId: id, direction: 'out', msgType: 'text', content, repliedBy: 'manual',
    });
    const h = tracker.getActive(conv.shopId, conv.customerUid);
    if (h) await distillHumanMemory(db, workspaceId, conv.shopId, conv.customerUid, h.reason, h.at).catch(() => null);
    return { delivered: Boolean(id), message: recorded.message };
  }

  async function toggleHandoff(workspaceId, conversationId, active, reason = '管理员手动切换') {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    if (active) await tracker.enter(workspaceId, conv.shopId, conv.customerUid, reason);
    else {
      const h = tracker.getActive(conv.shopId, conv.customerUid);
      if (h) await distillHumanMemory(db, workspaceId, conv.shopId, conv.customerUid, h.reason, h.at).catch(() => null);
      await tracker.end(workspaceId, conv.shopId, conv.customerUid);
    }
    return getCsConversation(db, workspaceId, conversationId);
  }

  async function draftReply(workspaceId, conversationId) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    const turns = await listCsMessages(db, workspaceId, conversationId, 20);
    const latest = [...turns].reverse().find(m => m.direction === 'in');
    if (!latest) throw new Error('当前会话没有可回复的买家消息');
    const shop = await getCsShop(db, workspaceId, conv.shopId);
    return runQianniuAgent(workspaceId, shop, conv.customerUid, latest.content, shop.settings?.modelId);
  }

  async function closeAll() {
    disposed = true;
    for (const w of workers.values()) { w.active = false; clearInterval(w.timer); w.client?.close(); }
    workers.clear();
  }

  return { startShop, stopShop, syncShop, getShopStatus, sendManualReply, toggleHandoff, draftReply, closeAll };
}
