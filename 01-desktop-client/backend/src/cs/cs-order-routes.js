import { ApiError, object, route, text, uuid } from '../http.js';
import { insertRiskLog, listCsMessages } from './cs-message-store.js';
import { getCsShop, readCsShopCredentials } from './cs-shop-store.js';
import { fetchDouyinOrder, readDouyinReceptionOrders } from './douyin-im-protocol.js';
import { PddOrderAndProductApi, PddSendMessage } from './pdd-cs-api.js';
import { PddHttpClient } from './pdd-http.js';
import { getPddOrderNote, listPddRemarkTags, updatePddOrderNote } from './pdd-order-notes.js';
import { fetchQianniuSoldOrders } from './qianniu-verify.js';

export function registerCsOrderRoutes(app, db, {
  vault, fetchImpl = globalThis.fetch, pddClientFactory = null, douyinOrderFetcher = null, qianniuOrderFetcher = null,
}) {
  const common = { manager: true, feature: 'customer-service', tags: ['CS orders & info'] };

  function makePddClient(shop, creds) {
    if (pddClientFactory) return pddClientFactory(shop, creds);
    return new PddHttpClient({ shopId: shop.id, userId: shop.platformUserId, cookies: creds.cookiesMap, fetchImpl });
  }

  route(app, 'GET', '/v1/cs/shops/:id/cs-info', {
    ...common,
    params: object({ id: uuid }),
  }, async req => {
    const shop = await getCsShop(db, req.context.workspaceId, req.params.id);
    if (shop.platform !== 'pdd') {
      return {
        currentCs: shop.accountName ? { csUid: shop.platformUserId || shop.id, nickname: shop.accountName, username: shop.accountName } : null,
        csList: [],
        error: '',
      };
    }
    const creds = await readCsShopCredentials(db, vault, req.context.workspaceId, shop.id);
    if (!creds.count) return { currentCs: null, csList: [], error: '店铺尚未登录或缺少 Cookie' };
    try {
      const api = new PddSendMessage(makePddClient(shop, creds));
      const csList = await api.getAssignCsList();
      const currentCs = csList.find(c => c.csUid === shop.platformUserId || c.username === shop.accountName) || csList[0] || null;
      return { currentCs, csList, error: '' };
    } catch (err) {
      return { currentCs: null, csList: [], error: err instanceof Error ? err.message : '读取客服列表失败' };
    }
  });

  route(app, 'GET', '/v1/cs/shops/:id/orders', {
    ...common,
    params: object({ id: uuid }),
    querystring: object({ customerUid: text(160, 0), conversationId: uuid }, []),
  }, async req => {
    const shop = await getCsShop(db, req.context.workspaceId, req.params.id);
    const creds = await readCsShopCredentials(db, vault, req.context.workspaceId, shop.id);
    if (!creds.count) throw new ApiError(409, 'SHOP_NOT_LOGGED_IN', '店铺尚未登录，无法查询平台订单');

    if (shop.platform === 'pdd') {
      if (!req.query.customerUid) return { items: [], total: 0, error: '请先选择一位买家会话' };
      const api = new PddOrderAndProductApi(makePddClient(shop, creds));
      const res = await api.listCustomerOrders(req.query.customerUid, { pageNo: 1, pageSize: 20 });
      return { items: res.orders || [], total: res.total || 0, error: res.success ? '' : (res.error_msg || '查询失败') };
    }
    if (shop.platform === 'douyin') {
      const history = req.query.conversationId
        ? await listCsMessages(db, req.context.workspaceId, req.query.conversationId, 40).catch(() => [])
        : [];
      const fetcher = douyinOrderFetcher ?? (oid => fetchDouyinOrder(creds.cookieHeader, oid, { fetchImpl }));
      const items = await readDouyinReceptionOrders(req.query.customerUid || '', history, fetcher);
      return { items, total: items.length, error: '' };
    }
    const fetcher = qianniuOrderFetcher ?? (h => fetchQianniuSoldOrders(h, { pageSize: 15, rateStatus: 'ALL', fetchImpl }));
    const res = await fetcher(creds.cookieHeader);
    const items = (res.list || []).map(o => ({
      orderSn: o.orderId, goodsName: o.itemTitle, spec: '', statusText: '已成交', orderAmountYuan: '', note: null,
    }));
    return { items, total: items.length, error: '' };
  });

  route(app, 'GET', '/v1/cs/shops/:id/remark-tags', {
    ...common,
    params: object({ id: uuid }),
  }, async req => {
    const shop = await getCsShop(db, req.context.workspaceId, req.params.id);
    if (shop.platform !== 'pdd') return { tags: [], error: '' };
    const creds = await readCsShopCredentials(db, vault, req.context.workspaceId, shop.id);
    if (!creds.count) return { tags: [], error: '店铺未登录' };
    try {
      const res = await listPddRemarkTags(makePddClient(shop, creds));
      return { tags: res.tags, error: res.error_msg || '' };
    } catch (err) {
      return { tags: [], error: err instanceof Error ? err.message : '读取旗帜标签失败' };
    }
  });

  route(app, 'POST', '/v1/cs/shops/:id/order-note', {
    ...common,
    params: object({ id: uuid }),
    body: object({
      orderSn: text(64, 4),
      remark: { type: 'string', maxLength: 300, nullable: true },
      remarkTag: { type: 'string', maxLength: 32, nullable: true },
      remarkTagName: { type: 'string', maxLength: 64, nullable: true },
    }, ['orderSn']),
  }, async req => {
    const shop = await getCsShop(db, req.context.workspaceId, req.params.id);
    if (shop.platform !== 'pdd') throw new ApiError(400, 'UNSUPPORTED_PLATFORM', '订单备注写入目前支持拼多多店铺');
    const creds = await readCsShopCredentials(db, vault, req.context.workspaceId, shop.id);
    if (!creds.count) throw new ApiError(409, 'SHOP_NOT_LOGGED_IN', '店铺未登录');
    const client = makePddClient(shop, creds);
    const before = await getPddOrderNote(client, req.body.orderSn).catch(() => ({ note: null, tag: null }));
    const wr = await updatePddOrderNote(client, req.body.orderSn, req.body);
    if (!wr.success) throw new ApiError(422, 'ORDER_NOTE_FAILED', wr.error_msg || '备注写入失败');
    const after = await getPddOrderNote(client, req.body.orderSn).catch(() => ({
      success: false, note: req.body.remark ?? null, tag: req.body.remarkTag ?? null, tagName: req.body.remarkTagName ?? null,
    }));
    await insertRiskLog(
      db, req.context.workspaceId, shop.id, 'order_note',
      `修改订单 ${req.body.orderSn} 备注`,
      JSON.stringify({ before: { note: before.note, tag: before.tag }, after: { note: after.note, tag: after.tag }, ok: true }),
    );
    return {
      ok: true,
      note: { note: after.note, tag: after.tag, tagName: after.tagName },
    };
  });
}
