import { PDD_ORIGIN } from './pdd-http.js';

export const CS_STATUS_ONLINE = 1;
export const CS_STATUS_OFFLINE = 3;

const SYNC_INIT_URL = `${PDD_ORIGIN}/plateau/sync/get_init_state`;
const SYNC_MSG_URL = `${PDD_ORIGIN}/plateau/sync/message`;
const SEND_MSG_URL = `${PDD_ORIGIN}/plateau/chat/send_message`;
const GOODS_CARD_URL = `${PDD_ORIGIN}/plateau/message/send/mallGoodsCard`;
const ASSIGN_CS_URL = `${PDD_ORIGIN}/latitude/assign/getAssignCsList`;
const SET_STATUS_URL = `${PDD_ORIGIN}/plateau/chat/set_csstatus`;
const GET_STATUS_URL = `${PDD_ORIGIN}/plateau/chat/getCsStatusSetting`;
const AUTH_TOKEN_URL = `${PDD_ORIGIN}/janus/api/subSystem/getAuthToken`;
const ORDER_LIST_URL = `${PDD_ORIGIN}/mangkhut/mms/recentOrderList`;
const USER_ORDERS_URL = `${PDD_ORIGIN}/latitude/order/userAllOrder`;
const RECOMMEND_GOODS_URL = `${PDD_ORIGIN}/latitude/goods/recommendGoods`;
const SEQ_TYPE_CHAT = 1;

const STATUS_RULES = [
  [/待付款|未付款|待支付/, 'unpaid'],
  [/退款成功|已退款|退款完成|退款中|退款申请/, 'refunded'],
  [/已发货|待收货|运输中|派件|已签收|已收货/, 'shipped'],
  [/待发货|未发货|待处理/, 'unshipped'],
];

function classifyOrderStatus(text) {
  if (!text) return 'unknown';
  for (const [re, kind] of STATUS_RULES) if (re.test(text)) return kind;
  return 'unknown';
}

function centToYuan(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? (n / 100).toFixed(2) : '';
}

function secondsToIso(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : '';
}

export class PddMessageSync {
  constructor(client) { this.client = client; }

  async getInitCursor() {
    const body = await this.client.request('POST', SYNC_INIT_URL, { body: {}, injectAntiContent: true });
    if (body?.success !== true) return null;
    const list = body.result?.init_sync_value ?? [];
    const chat = list.find(x => Number(x?.seq_type) === SEQ_TYPE_CHAT);
    const seq = chat ? Number(chat.seq_id) : NaN;
    return Number.isFinite(seq) ? seq : null;
  }

  async fetchSince(seqId) {
    const body = await this.client.request('POST', SYNC_MSG_URL, {
      body: { sync_key: [{ seq_id: seqId, seq_type: SEQ_TYPE_CHAT }] },
      injectAntiContent: true,
    });
    if (body?.success !== true) return null;
    const syncData = body.result?.sync_data ?? [];
    const chat = syncData.find(s => Number(s?.seq_type) === SEQ_TYPE_CHAT) ?? syncData[0];
    if (!chat) return { frames: [], nextSeq: seqId, hasMore: false, hasGap: false };
    return {
      frames: Array.isArray(chat.data) ? chat.data : [],
      nextSeq: Number(chat.seq_id ?? seqId),
      hasMore: chat.has_more === true,
      hasGap: chat.has_gap === true,
    };
  }
}

export function pddWriteConfirmed(body) {
  if (body?.success!==true || body.result===false || body.result===null) return false;
  if (body.result?.success!==undefined && body.result.success!==true) return false;
  return [body.error_code,body.errorCode,body.result?.error_code,body.result?.errorCode]
    .every(code=>code==null || [0,'0',1000000,'1000000'].includes(code));
}

export class PddSendMessage {
  constructor(client) { this.client = client; }

  async sendText(recipientUid, content) {
    const body = await this.client.request('POST', SEND_MSG_URL, {
      injectAntiContent: true,
      noReplay: true,
      body: {
        data: {
          cmd: 'send_message',
          request_id: Date.now(),
          message: {
            to: { role: 'user', uid: recipientUid },
            from: { role: 'mall_cs' },
            content,
            msg_id: null,
            type: 0,
            is_aut: 0,
            manual_reply: 1,
          },
        },
        client: 'WEB',
      },
    });
    if (pddWriteConfirmed(body)) return { success: true, data: body };
    return null;
  }

  async sendImage(recipientUid, imageUrl) {
    const body = await this.client.request('POST', SEND_MSG_URL, {
      injectAntiContent: true,
      noReplay: true,
      body: {
        data: {
          cmd: 'send_message',
          request_id: Date.now(),
          message: {
            to: { role: 'user', uid: recipientUid },
            from: { role: 'mall_cs' },
            content: imageUrl,
            msg_id: null,
            chat_type: 'cs',
            type: 1,
            is_aut: 0,
            manual_reply: 1,
          },
        },
        client: 'WEB',
      },
    });
    return pddWriteConfirmed(body) ? { success: true, data: body } : null;
  }

  async sendMallGoodsCard(recipientUid, goodsId, bizType = 2) {
    const body = await this.client.request('POST', GOODS_CARD_URL, {
      injectAntiContent: true,
      noReplay: true,
      body: { uid: recipientUid, goods_id: goodsId, biz_type: bizType },
    });
    return body ? { success: pddWriteConfirmed(body), data: body } : null;
  }

  async getAssignCsList() {
    const body = await this.client.request('POST', ASSIGN_CS_URL, { body: { wechatCheck: true }, injectAntiContent: true });
    const raw = body?.success === true ? body.result?.csList : null;
    if (!raw) return [];
    const list = Array.isArray(raw) ? raw : Object.entries(raw).map(([csUid, v]) => ({ csUid, ...(v || {}) }));
    return list.map(item => ({
      csUid: String(item.csUid ?? item.csid ?? item.cs_uid ?? item.uid ?? ''),
      nickname: String(item.nickname ?? item.username ?? ''),
      username: String(item.username ?? ''),
      recvUser: Number(item.recvUser ?? 0),
      unreplyNum: Number(item.unreplyNum ?? 0),
    })).filter(x => x.csUid);
  }
}

export class PddAccountMonitor {
  constructor(client) { this.client = client; }

  async setCsStatus(status) {
    const body = await this.client.request('POST', SET_STATUS_URL, {
      body: { data: { cmd: 'set_csstatus', status }, client: 'WEB' },
    });
    return body?.success === true;
  }

  async getCsStatus() {
    const body = await this.client.request('POST', GET_STATUS_URL, { body: { is_mobile: false } });
    if (body?.success !== true) return null;
    const status = body.result?.status;
    return typeof status === 'number' ? status : null;
  }

  async getAuthToken() {
    const body = await this.client.request('POST', AUTH_TOKEN_URL, { body: { subSystemId: 17 }, injectAntiContent: true });
    const token = body?.success === true ? body.result?.authToken : '';
    if (typeof token !== 'string' || !token) throw new Error('getAuthToken 未返回有效 token');
    return token;
  }
}

export class PddOrderAndProductApi {
  constructor(client) { this.client = client; }

  async getOrderBySn(orderSn) {
    const wanted = String(orderSn ?? '').trim();
    if (!wanted) return { success: false, error_msg: '订单号不能为空' };
    const now = Math.floor(Date.now() / 1000);
    const body = await this.client.request('POST', ORDER_LIST_URL, {
      injectAntiContent: true,
      headers: { referer: `${PDD_ORIGIN}/orders/list?msfrom=mms_sidenav`, origin: PDD_ORIGIN },
      body: {
        orderSn: wanted, orderType: 0, afterSaleType: 0, remarkStatus: -1, urgeShippingStatus: -1,
        groupStartTime: now - 90 * 86400, groupEndTime: now, pageNumber: 1, pageSize: 20, sortType: 10,
        hideRegionBlackDelayShipping: false, mobile: '',
      },
    });
    if (Number(body?.errorCode ?? body?.error_code ?? -1) !== 0 && body?.success !== true) {
      return { success: false, error_msg: String(body?.errorMsg ?? body?.msg ?? '订单查询失败') };
    }
    const items = body?.result?.pageItems ?? body?.result?.orders ?? [];
    const raw = items.find(o => String(o?.order_sn ?? o?.orderSn ?? '').trim() === wanted);
    if (!raw) return { success: false, error_msg: `未查到订单 ${wanted}` };
    const statusText = typeof raw.order_status_str === 'string' ? raw.order_status_str.trim() : '';
    return {
      success: true,
      order: {
        orderSn: wanted,
        statusText,
        statusKind: classifyOrderStatus(statusText),
        goodsName: String(raw.goods_name ?? ''),
        spec: String(raw.spec ?? ''),
        goodsNumber: Number(raw.goods_number ?? 1),
        orderAmountYuan: centToYuan(raw.order_amount),
        shippingTimeIso: secondsToIso(raw.shipping_time),
        promiseShippingIso: secondsToIso(raw.promise_shipping_time),
        trackingNumber: String(raw.tracking_number ?? ''),
        receiverRegion: ['province_name', 'city_name', 'district_name'].map(k => raw[k]).filter(Boolean).join(' '),
      },
    };
  }

  async listCustomerOrders(customerUid, { pageNo = 1, pageSize = 20 } = {}) {
    const body = await this.client.request('POST', USER_ORDERS_URL, {
      injectAntiContent: true,
      headers: { referer: `${PDD_ORIGIN}/chat-merchant/index.html`, origin: PDD_ORIGIN },
      body: { uid: customerUid, pageNo, pageSize },
    });
    if (Number(body?.errorCode ?? body?.error_code ?? -1) !== 1000000 && body?.success !== true) {
      return { success: false, orders: [], total: 0, historyTotal: 0, error_msg: String(body?.errorMsg ?? '查询客户订单失败') };
    }
    const rawList = Array.isArray(body?.result?.orders) ? body.result.orders : [];
    const orders = rawList.map(o => {
      const orderSn = String(o?.orderSn ?? '').trim();
      if (!orderSn) return null;
      const g = o.orderGoodsList ?? {};
      const statusText = String(o.orderStatusStr ?? '').trim();
      return {
        orderSn,
        statusText,
        statusKind: classifyOrderStatus(statusText),
        goodsName: String(g.goodsName ?? ''),
        spec: String(g.spec ?? ''),
        goodsNumber: Number(g.goodsNumber ?? 0),
        orderAmountYuan: centToYuan(o.orderAmount),
        promiseShippingIso: secondsToIso(o.promiseShippingTime),
        shippingTimeIso: secondsToIso(o.shippingTime),
        trackingNumber: String(o.trackingNumber ?? ''),
        hasAfterSales: Boolean(o.afterSalesInfo && o.afterSalesInfo.afterSalesStatus !== undefined && o.afterSalesInfo.afterSalesStatus !== null),
        note: typeof o.note === 'string' && o.note ? o.note : null,
      };
    }).filter(Boolean);
    return { success: true, orders, total: Number(body?.result?.total ?? orders.length), historyTotal: Number(body?.result?.historyTotal ?? 0) };
  }

  async getProductList(pageNum = 1, pageSize = 10) {
    const body = await this.client.request('POST', RECOMMEND_GOODS_URL, {
      injectAntiContent: true,
      headers: { referer: `${PDD_ORIGIN}/chat-merchant/index.html` },
      body: { uid: '', pageNum, pageSize },
    });
    if (body?.success !== true) return { success: false, products: [], total: 0, error_msg: String(body?.errorMsg ?? '获取商品失败') };
    const list = Array.isArray(body.result?.onSaleGoods) ? body.result.onSaleGoods : [];
    const products = list.map(g => ({
      goodsId: Number(g.goodsId ?? 0),
      goodsName: String(g.goodsName ?? ''),
      price: g.minOnSaleGroupPrice ? centToYuan(g.minOnSaleGroupPrice) : null,
      quantity: g.quantity==null ? null : Number(g.quantity),
    }));
    return { success: true, products, total: Number(body.result?.total ?? products.length) };
  }
}
