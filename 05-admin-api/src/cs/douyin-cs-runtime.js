import { runLiveReply } from './cs-live-reply.js';
import { createDouyinCsChannel } from './douyin-channel.js';
import { createDouyinCustomerAgent } from './douyin-cs-agent.js';
import { DOUYIN_LOGIN_REQUIRED, fetchDouyinOrder, readDouyinReceptionOrders } from './douyin-im-protocol.js';
import { CUSTOMER_HANDOFF_REGEX, CUSTOMER_HANDOFF_REPLY, createCsHandoffTracker } from './cs-handoff-state.js';
import {
  findRecentCsOutbound, getCsConversation, insertRiskLog, isDuplicateCsMsg,
  listActiveHandoffs, listCsMessages, recordCsMessage,
} from './cs-message-store.js';
import { distillHumanMemory, listCsRules } from './cs-ops-store.js';
import { AiGate, RiskControl, createReplyEngine } from './cs-reply-engine.js';
import { getCsShop, markCsShopStatus, readCsShopCredentials } from './cs-shop-store.js';

const MAX_LIVE_AGE_MS = 5 * 60_000;

export function createDouyinCsRuntime({
  db, vault, providers, stateDir = '', fetchImpl = globalThis.fetch,
  launchBrowser, transportFactory, pollMs = 2500,
  riskControl = new RiskControl(), aiGate = new AiGate(),
}) {
  const workers = new Map();
  const engineCache = new Map();
  const tracker = createCsHandoffTracker({ db, label: '抖店' });
  let disposed = false;

  async function readConv(workspaceId, shopId, customerUid) {
    const res = await db.query(
      'SELECT id, handoff_active AS "handoffActive", handoff_reason AS "handoffReason", handoff_at AS "handoffAt" FROM cs_conversations WHERE workspace_id = $1 AND shop_id = $2 AND customer_uid = $3 LIMIT 1',
      [workspaceId, shopId, customerUid],
    );
    return res.rows?.[0] ?? null;
  }

  function agentAndEngineFor(workspaceId) {
    if (engineCache.has(workspaceId)) return engineCache.get(workspaceId);
    const agent = createDouyinCustomerAgent({
      db, providers,
      depsFor(shopId, customerUid) {
        const w = workers.get(shopId);
        const cookieHeader = w?.cookieHeader || '';
        return {
          workspaceId,
          shopName: w?.shop?.shopName ?? '',
          modelId: w?.shop?.settings?.modelId,
          systemPrompt: w?.shop?.settings?.systemPrompt ?? '',
          handoff: reason => tracker.enter(workspaceId, shopId, customerUid, reason),
          async readOrders() {
            const conv = await readConv(workspaceId, shopId, customerUid);
            const history = conv?.id ? await listCsMessages(db, workspaceId, conv.id, 30).catch(() => []) : [];
            return readDouyinReceptionOrders(customerUid, history, oid =>
              cookieHeader ? fetchDouyinOrder(cookieHeader, oid, { fetchImpl }).catch(() => null) : Promise.resolve(null));
          },
        };
      },
    });
    const engine = createReplyEngine({
      db, workspaceId, riskControl, aiGate, agent,
      onRiskLog: (ctx, reason) => insertRiskLog(db, workspaceId, ctx.shopId, 'risk_limit', reason, ctx.senderId),
      onAiFallback: (ctx, err) => insertRiskLog(db, workspaceId, ctx.shopId, 'ai_fallback', `抖店 AI 回复失败：${err.message}`, ctx.content ?? ''),
    });
    const pair = { agent, engine };
    engineCache.set(workspaceId, pair);
    return pair;
  }

  async function handleLiveMessages(worker, added) {
    const { workspaceId, shop } = worker;
    for (const msg of added) {
      if (msg.direction === 'merchant') {
        const echo = await findRecentCsOutbound(db, shop.id, msg.buyerId, msg.content);
        if (!echo || echo.repliedBy === 'manual') {
          tracker.markTouched(shop.id, msg.buyerId);
          await tracker.enter(workspaceId, shop.id, msg.buyerId, '商家工作台人工回复');
          const h = tracker.getActive(shop.id, msg.buyerId);
          if (h) await distillHumanMemory(db, workspaceId, shop.id, msg.buyerId, h.reason, h.at).catch(() => null);
        }
        continue;
      }
      if (msg.direction !== 'buyer' || (msg.at && Date.now() - msg.at > MAX_LIVE_AGE_MS)) continue;
      const content = String(msg.content ?? '').trim();
      if (!content && !msg.imageUrl) continue;
      const rules = (await listCsRules(db, workspaceId, { shopId: shop.id })).filter(r => r.enabled);
      const handoffHit = rules.find(r => ['transfer', 'handoff'].includes(r.ruleType) && r.pattern && content.includes(r.pattern));
      if (CUSTOMER_HANDOFF_REGEX.test(content) || handoffHit) {
        const reason = handoffHit ? `命中转人工规则：${handoffHit.pattern}` : '客户主动要求转人工';
        if (await tracker.enter(workspaceId, shop.id, msg.buyerId, reason) && worker.transport) {
          if (shop.settings?.serviceMode==='assist' || !worker.active) continue;
          const notice = await worker.transport.send({ conversationId: msg.conversationId, buyerId: msg.buyerId, text: CUSTOMER_HANDOFF_REPLY }).catch(() => null);
          if (!notice?.id) {
            await insertRiskLog(db,workspaceId,shop.id,'cs_unconfirmed','转人工通知未收到平台确认');
            continue;
          }
          await recordCsMessage(db, {
            workspaceId, shopId: shop.id, platform: 'douyin', customerUid: msg.buyerId,
            conversationKey: msg.conversationId, msgId:notice.id, direction: 'out', msgType: 'text', content: CUSTOMER_HANDOFF_REPLY, repliedBy: 'handoff',
          });
        }
        continue;
      }
      const conv = await readConv(workspaceId, shop.id, msg.buyerId);
      if (await tracker.isHandled(workspaceId, shop.id, msg.buyerId, conv)) continue;
      await runLiveReply({
        db,workspaceId,shop,record:msg.record,engine:agentAndEngineFor(workspaceId).engine,authorized:worker.authorized,
        active:()=>worker.active && workers.get(shop.id)===worker && !!worker.transport,
        handoff:reason=>tracker.enter(workspaceId,shop.id,msg.buyerId,reason),
        send:async text=>{
          const sent = await worker.transport.send({conversationId:msg.conversationId,buyerId:msg.buyerId,text});
          return {confirmed:Boolean(sent?.id),id:sent?.id};
        },
      });
    }
  }

  async function ingestOnce(worker, { triggerReply = true } = {}) {
    if (worker.active && worker.authorized && !await worker.authorized()) throw new Error('店铺客服授权失效');
    worker.shop = await getCsShop(db, worker.workspaceId, worker.shop.id);
    if (!worker.transport) {
      const factory = transportFactory ?? (opts => createDouyinCsChannel(opts));
      worker.transport = await factory({ shopId: worker.shop.id, cookies: worker.cookieList, stateDir, launchBrowser });
    }
    const wire = await worker.transport.read();
    const added = [];
    for (const msg of wire) {
      if (msg.id && await isDuplicateCsMsg(db, worker.shop.id, msg.id)) continue;
      const dir = msg.direction === 'buyer' ? 'in' : 'out';
      const content = msg.content || (msg.orderId ? `[订单 ${msg.orderId}]` : msg.imageUrl ? '[图片]' : '');
      if (!content) continue;
      const res = await recordCsMessage(db, {
        workspaceId: worker.workspaceId, shopId: worker.shop.id, platform: 'douyin',
        customerUid: msg.buyerId, customerName: msg.buyerName || '', conversationKey: msg.conversationId,
        msgId: msg.id || '', direction: dir, msgType: msg.kind || 'text',
        content, rawContent: msg.orderId || '', mediaUrl: msg.imageUrl || '', goodsRef: msg.productId, skuRef:msg.skuId,
        ...(dir === 'out' ? { repliedBy: 'manual' } : {}),
      });
      if (res.inserted) added.push({...msg,record:res});
    }
    worker.state = 'running';
    worker.lastError = '';
    worker.lastSyncSuccessAt = Date.now();
    const wasObserved = worker.observed;
    worker.observed = true;
    if (triggerReply && wasObserved && added.length) await handleLiveMessages(worker, added);
    return { synced: added.length, state: worker.state };
  }

  async function poll(worker) {
    if (disposed || !worker.active || workers.get(worker.shop.id) !== worker) return;
    try {
      await ingestOnce(worker, { triggerReply: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      worker.lastError = msg;
      await worker.transport?.close?.().catch(() => {});
      worker.transport = null;
      if (err?.code === DOUYIN_LOGIN_REQUIRED) {
        worker.state = 'login-required';
        worker.active = false;
        await markCsShopStatus(db, worker.workspaceId, worker.shop.id, { status: 'expired', lastError: msg });
        return;
      }
      worker.state = 'reconnecting';
    } finally {
      if (!disposed && worker.active && workers.get(worker.shop.id) === worker) {
        worker.timer = setTimeout(() => void poll(worker), worker.state === 'running' ? pollMs : pollMs * 4);
        worker.timer.unref?.();
      }
    }
  }

  async function createWorker(workspaceId, shopId) {
    const shop = await getCsShop(db, workspaceId, shopId);
    if (shop.platform !== 'douyin') throw new Error('该店铺不是抖店平台');
    const creds = await readCsShopCredentials(db, vault, workspaceId, shopId);
    if (!creds.count) throw new Error('抖店尚未登录或导入 Cookie');
    const worker = {
      workspaceId, shop, cookieHeader: creds.cookieHeader, cookieList: creds.cookieList,
      transport: null, timer: null, observed: false, state: 'starting', lastError: '', lastSyncSuccessAt: 0, active: false,
    };
    workers.set(shopId, worker);
    return worker;
  }

  async function startShop(workspaceId, shopId, authorized) {
    const existing = workers.get(shopId);
    if (existing?.active) return getShopStatus(workspaceId, shopId);
    const worker = existing ?? await createWorker(workspaceId, shopId);
    worker.authorized = authorized;
    worker.active = true;
    worker.state = 'starting';
    await ingestOnce(worker, { triggerReply: false }).catch(err => {
      worker.lastError = err instanceof Error ? err.message : String(err);
      worker.state = err?.code === DOUYIN_LOGIN_REQUIRED ? 'login-required' : 'reconnecting';
      if (err?.code === DOUYIN_LOGIN_REQUIRED) worker.active = false;
    });
    if (worker.active) {
      worker.timer = setTimeout(() => void poll(worker), pollMs);
      worker.timer.unref?.();
    }
    return getShopStatus(workspaceId, shopId);
  }

  async function syncShop(workspaceId, shopId) {
    const worker = workers.get(shopId) ?? await createWorker(workspaceId, shopId);
    const res = await ingestOnce(worker, { triggerReply: false });
    return { shopId, platform: 'douyin', ...res };
  }

  async function stopShop(workspaceId, shopId) {
    await getCsShop(db, workspaceId, shopId);
    const w = workers.get(shopId);
    if (w) { w.active = false; clearTimeout(w.timer); await w.transport?.close?.().catch(() => {}); workers.delete(shopId); }
    return { shopId, platform: 'douyin', state: 'stopped', aiGate: aiGate.stats() };
  }

  async function getShopStatus(workspaceId, shopId) {
    await getCsShop(db, workspaceId, shopId);
    const w = workers.get(shopId);
    const activeHandoffs = await listActiveHandoffs(db, workspaceId, shopId);
    return { shopId, platform: 'douyin', state: w?.state ?? 'stopped', lastError: w?.lastError ?? '', lastSyncSuccessAt: w?.lastSyncSuccessAt ?? 0, activeHandoffs: activeHandoffs.length, aiGate: aiGate.stats() };
  }

  async function sendManualReply(workspaceId, conversationId, { content }) {
    const conv = await getCsConversation(db, workspaceId, conversationId);
    const w = workers.get(conv.shopId) ?? await createWorker(workspaceId, conv.shopId);
    if (!w.transport) {
      const factory = transportFactory ?? (opts => createDouyinCsChannel(opts));
      w.transport = await factory({ shopId: conv.shopId, cookies: w.cookieList, stateDir, launchBrowser });
    }
    tracker.markTouched(conv.shopId, conv.customerUid);
    await tracker.enter(workspaceId, conv.shopId, conv.customerUid, '工作台人工回复');
    const sent = await w.transport.send({ conversationId: conv.conversationKey, buyerId: conv.customerUid, text: content }).catch(()=>null);
    if (!sent?.id) {
      await insertRiskLog(db,workspaceId,conv.shopId,'cs_unconfirmed','人工回复未收到平台确认');
      return {delivered:false,message:null};
    }
    const recorded = await recordCsMessage(db, {
      workspaceId, shopId: conv.shopId, platform: 'douyin', customerUid: conv.customerUid,
      conversationKey: conv.conversationKey, msgId: sent?.id || '', direction: 'out', msgType: 'text', content, repliedBy: 'manual',
    });
    const h = tracker.getActive(conv.shopId, conv.customerUid);
    if (h) await distillHumanMemory(db, workspaceId, conv.shopId, conv.customerUid, h.reason, h.at).catch(() => null);
    return { delivered: Boolean(sent?.id), message: recorded.message };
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
    if (!workers.has(conv.shopId)) await createWorker(workspaceId, conv.shopId).catch(() => null);
    const res = await agentAndEngineFor(workspaceId).agent.draft({
      shopId: conv.shopId, senderId: conv.customerUid, content: latest.content, kind: latest.msgType, mediaUrl: latest.mediaUrl, shopSettings: shop.settings,
    });
    return { text: res.text || '', handoff: Boolean(res.handoff), model: res.modelName || '' };
  }

  async function closeAll() {
    disposed = true;
    for (const w of workers.values()) { w.active = false; clearTimeout(w.timer); await w.transport?.close?.().catch(() => {}); }
    workers.clear();
  }

  return { startShop, stopShop, syncShop, getShopStatus, sendManualReply, toggleHandoff, draftReply, closeAll };
}
