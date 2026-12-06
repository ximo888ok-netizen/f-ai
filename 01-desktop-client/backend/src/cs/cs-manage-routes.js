import { row } from '../db.js';
import { ApiError, array, bool, choice, freeObject, integer, object, route, text, uuid } from '../http.js';
import { invokeCsChat, sanitizeModelReply } from './cs-llm-bridge.js';
import { listCsConversations, listCsMessages, listRiskLogs } from './cs-message-store.js';
import {
  batchCreateCsKnowledge, createCsKnowledge, createCsRule, createManualMemory,
  deleteAgentMemory, deleteCsKnowledge, deleteCsRule,
  listAgentMemories, listCsKnowledge, listCsRules, listCsTickets,
  updateAgentMemory, updateCsKnowledge, updateCsRule, updateCsTicket,
} from './cs-ops-store.js';
import { CS_PLATFORMS, getCsShop, readCsShopCredentials } from './cs-shop-store.js';
import { PddOrderAndProductApi } from './pdd-cs-api.js';
import { PddHttpClient } from './pdd-http.js';

const ruleTypes = choice('blacklist', 'filter', 'keyword', 'product', 'transfer', 'handoff', 'default');
const matchModes = choice('contains', 'exact', 'regex');
const idAsInt = { type: 'string', pattern: '^\\d+$' };

export function registerCsManageRoutes(app, db, { vault = null, providers = null, fetchImpl = globalThis.fetch } = {}) {
  const common = { manager: true, feature: 'customer-service', tags: ['CS management'] };

  route(app, 'GET', '/v1/cs/rules', {
    ...common,
    querystring: object({ shopId: uuid, ruleType: ruleTypes }, []),
  }, async req => ({ items: await listCsRules(db, req.context.workspaceId, req.query) }));

  route(app, 'POST', '/v1/cs/rules', {
    ...common,
    body: object({
      shopId: { ...uuid, nullable: true },
      ruleType: ruleTypes,
      matchMode: matchModes,
      pattern: text(500, 0),
      productId: text(64, 0),
      reply: text(4000, 0),
      replyOnce: bool,
      priority: integer(0, 10000),
      enabled: bool,
    }, ['ruleType']),
  }, async (req, reply) => {
    reply.code(201);
    return { rule: await createCsRule(db, req.context.workspaceId, req.body) };
  });

  route(app, 'PATCH', '/v1/cs/rules/:id', {
    ...common,
    params: object({ id: uuid }),
    body: object({
      matchMode: matchModes, pattern: text(500, 0), productId: text(64, 0),
      reply: text(4000, 0), replyOnce: bool, priority: integer(0, 10000), enabled: bool,
    }, []),
  }, async req => ({ rule: await updateCsRule(db, req.context.workspaceId, req.params.id, req.body) }));

  route(app, 'DELETE', '/v1/cs/rules/:id', {
    ...common,
    params: object({ id: uuid }),
  }, async req => { await deleteCsRule(db, req.context.workspaceId, req.params.id); return { deleted: true }; });

  route(app, 'GET', '/v1/cs/tickets', {
    ...common,
    querystring: object({ shopId: uuid, status: choice('open', 'resolved', 'closed'), limit: integer(1, 300) }, []),
  }, async req => ({ items: await listCsTickets(db, req.context.workspaceId, req.query) }));

  route(app, 'PATCH', '/v1/cs/tickets/:id', {
    ...common,
    params: object({ id: idAsInt }),
    body: object({ status: choice('open', 'resolved', 'closed') }),
  }, async req => ({ ticket: await updateCsTicket(db, req.context.workspaceId, req.params.id, req.body) }));

  route(app, 'GET', '/v1/cs/memories', {
    ...common,
    querystring: object({ shopId: uuid, limit: integer(1, 300) }, []),
  }, async req => ({ items: await listAgentMemories(db, req.context.workspaceId, req.query) }));

  route(app, 'POST', '/v1/cs/memories', {
    ...common,
    body: object({ shopId: uuid, customerQuestion: text(1000, 1), humanReply: text(2000, 1), triggerReason: text(200, 0) }, ['shopId', 'customerQuestion', 'humanReply']),
  }, async (req, reply) => {
    await getCsShop(db, req.context.workspaceId, req.body.shopId);
    reply.code(201);
    return { memory: await createManualMemory(db, req.context.workspaceId, req.body) };
  });

  route(app, 'PATCH', '/v1/cs/memories/:id', {
    ...common,
    params: object({ id: idAsInt }),
    body: object({ enabled: bool, customerQuestion: text(1000, 1), humanReply: text(2000, 1) }, []),
  }, async req => ({ memory: await updateAgentMemory(db, req.context.workspaceId, req.params.id, req.body) }));

  route(app, 'DELETE', '/v1/cs/memories/:id', {
    ...common,
    params: object({ id: idAsInt }),
  }, async req => { await deleteAgentMemory(db, req.context.workspaceId, req.params.id); return { deleted: true }; });

  route(app, 'GET', '/v1/cs/knowledge', {
    ...common,
    querystring: object({ platform: choice(...CS_PLATFORMS), shopId: uuid, kind: choice('faq', 'product') }, []),
  }, async req => ({ items: await listCsKnowledge(db, req.context.workspaceId, req.query) }));

  route(app, 'POST', '/v1/cs/knowledge', {
    ...common,
    body: object({
      shopId: { ...uuid, nullable: true },
      platform: choice(...CS_PLATFORMS),
      kind: choice('faq', 'product'),
      goodsId: text(64, 0),
      title: text(200, 1),
      content: text(8000, 1),
      metadata: freeObject,
      enabled: bool,
    }, ['platform', 'kind', 'title', 'content']),
  }, async (req, reply) => {
    reply.code(201);
    return { entry: await createCsKnowledge(db, req.context.workspaceId, req.body) };
  });

  route(app, 'POST', '/v1/cs/knowledge/batch', {
    ...common,
    body: object({
      shopId: { ...uuid, nullable: true },
      platform: choice(...CS_PLATFORMS),
      kind: choice('faq', 'product'),
      items: array(object({ title: text(200, 1), content: text(8000, 1), goodsId: text(64, 0), kind: choice('faq', 'product') }, ['title', 'content']), 200),
    }, ['platform', 'items']),
  }, async (req, reply) => {
    const items = await batchCreateCsKnowledge(db, req.context.workspaceId, req.body);
    reply.code(201);
    return { count: items.length, items };
  });

  route(app, 'POST', '/v1/cs/knowledge/sync-products', {
    ...common,
    body: object({ shopId: uuid }, ['shopId']),
  }, async req => {
    if (!vault) throw new ApiError(501, 'VAULT_UNAVAILABLE', '当前环境不支持读取店铺凭据');
    const shop = await getCsShop(db, req.context.workspaceId, req.body.shopId);
    const creds = await readCsShopCredentials(db, vault, req.context.workspaceId, shop.id);
    if (!creds.count) throw new ApiError(409, 'SHOP_NOT_LOGGED_IN', '请先登录该店铺再同步商品知识');
    let products = [];
    if (shop.platform === 'pdd') {
      const api = new PddOrderAndProductApi(new PddHttpClient({ shopId: shop.id, userId: shop.platformUserId, cookies: creds.cookiesMap, fetchImpl }));
      const res = await api.getProductList(1, 30);
      if (!res.success) throw new ApiError(502, 'PRODUCT_SYNC_FAILED', res.error_msg || '拉取拼多多商品失败');
      products = res.products.map(p => ({ goodsId: String(p.goodsId), title: p.goodsName, content: `商品ID: ${p.goodsId}\n售价: ¥${p.price ?? '—'}\n库存: ${p.quantity}`, kind: 'product' }));
    } else if (shop.platform === 'douyin') {
      const url = 'https://fxg.jinritemai.com/product/tproduct/list?page=0&pageSize=20&status=0';
      const r = await fetchImpl(url, { headers: { cookie: creds.cookieHeader, accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new ApiError(502, 'PRODUCT_SYNC_FAILED', `抖店商品列表 HTTP ${r.status}`);
      const json = await r.json();
      const list = Array.isArray(json?.data) ? json.data : [];
      products = list.map(g => ({ goodsId: String(g.product_id ?? ''), title: String(g.name ?? '未命名商品'), content: `商品ID: ${g.product_id}\n价格: ¥${Number(g.market_price || 0) / 100}\n状态: 在售`, kind: 'product' }));
    } else {
      throw new ApiError(400, 'UNSUPPORTED_PLATFORM', '千牛知识库请使用手动录入或 TXT 导入');
    }
    const existing = await listCsKnowledge(db, req.context.workspaceId, { platform: shop.platform, shopId: shop.id, kind: 'product' });
    const known = new Set(existing.map(x => `${x.goodsId}:${x.title}`));
    const fresh = products.filter(p => !known.has(`${p.goodsId}:${p.title}`));
    const inserted = await batchCreateCsKnowledge(db, req.context.workspaceId, { shopId: shop.id, platform: shop.platform, kind: 'product', items: fresh });
    return { synced: inserted.length, totalScanned: products.length };
  });

  route(app, 'POST', '/v1/cs/knowledge/ai-learn', {
    ...common,
    body: object({ shopId: uuid, limit: integer(5, 50) }, ['shopId']),
  }, async req => {
    const shop = await getCsShop(db, req.context.workspaceId, req.body.shopId);
    const convs = await listCsConversations(db, req.context.workspaceId, { shopId: shop.id, limit: 10 });
    const samples = [];
    for (const c of convs.slice(0, 6)) {
      const msgs = await listCsMessages(db, req.context.workspaceId, c.id, 12);
      for (let i = 1; i < msgs.length; i++) {
        if (msgs[i].direction === 'out' && msgs[i].repliedBy === 'manual' && msgs[i - 1].direction === 'in') {
          samples.push(`买家问：${msgs[i - 1].content}\n客服答：${msgs[i].content}`);
        }
      }
    }
    if (!samples.length) return { learned: 0, items: [], message: '近期暂无人工示范回复可供提炼' };
    if (!providers) return { learned: 0, items: [], message: '工作区尚未配置模型能力' };
    const resp = await invokeCsChat(providers, {
      workspaceId: req.context.workspaceId,
      modelId: shop.settings?.modelId,
      messages: [
        { role: 'system', content: '请从以下商家客服真实人工对话中提炼通用 FAQ 知识条目，严格输出 JSON 数组 [{"title":"问题标题","content":"标准回答"}]，最多 6 条。' },
        { role: 'user', content: samples.slice(0, req.body.limit ?? 12).join('\n---\n') },
      ],
    });
    let parsed = [];
    try {
      const m = String(resp.text || '').match(/\[[\s\S]*\]/);
      parsed = m ? JSON.parse(m[0]) : [];
    } catch { parsed = []; }
    const created = await batchCreateCsKnowledge(db, req.context.workspaceId, {
      shopId: shop.id, platform: shop.platform, kind: 'faq',
      items: Array.isArray(parsed) ? parsed.slice(0, 8) : [],
    });
    return { learned: created.length, items: created };
  });

  route(app, 'PATCH', '/v1/cs/knowledge/:id', {
    ...common,
    params: object({ id: uuid }),
    body: object({ title: text(200, 1), content: text(8000, 1), goodsId: text(64, 0), metadata: freeObject, enabled: bool }, []),
  }, async req => ({ entry: await updateCsKnowledge(db, req.context.workspaceId, req.params.id, req.body) }));

  route(app, 'DELETE', '/v1/cs/knowledge/:id', {
    ...common,
    params: object({ id: uuid }),
  }, async req => { await deleteCsKnowledge(db, req.context.workspaceId, req.params.id); return { deleted: true }; });

  route(app, 'GET', '/v1/cs/summary', {
    ...common,
    querystring: object({ shopId: uuid }, []),
  }, async req => {
    const { workspaceId } = req.context;
    const { shopId } = req.query;
    const scope = [workspaceId, shopId ?? null];
    const scopedToShop = 'workspace_id = $1 AND ($2::uuid IS NULL OR shop_id = $2)';
    const [rules, tickets, memories, risks, conversations, kb] = await Promise.all([
      listCsRules(db, workspaceId, { shopId }),
      row(db, `SELECT COUNT(*)::int AS "openTickets" FROM cs_tickets WHERE ${scopedToShop} AND status = 'open'`, scope),
      listAgentMemories(db, workspaceId, { shopId, limit: 20 }),
      listRiskLogs(db, workspaceId, { shopId, limit: 20 }),
      row(db, `SELECT COUNT(*)::int AS sessions, COALESCE(SUM(unread_count), 0)::int AS unread,
        COUNT(*) FILTER (WHERE handoff_active)::int AS "activeHandoffs"
        FROM cs_conversations WHERE ${scopedToShop}`, scope),
      listCsKnowledge(db, workspaceId, { shopId }),
    ]);
    return {
      rules: rules.length,
      openTickets: tickets.openTickets,
      memories: memories.length,
      recentRisks: risks.length,
      ...conversations,
      knowledgeCount: kb.length,
    };
  });
}
