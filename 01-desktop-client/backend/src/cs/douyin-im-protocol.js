export const DOUYIN_WORKSPACE_ORIGIN = 'https://im.jinritemai.com';
export const DOUYIN_WORKSPACE_URL = `${DOUYIN_WORKSPACE_ORIGIN}/pc_seller_v2/main/workspace`;
export const DOUYIN_RECEPTION_PAGE_SIZE = 200;
export const DOUYIN_LOGIN_REQUIRED = 'DOUYIN_LOGIN_REQUIRED';
export const DOUYIN_DISCONNECTED = 'DOUYIN_DISCONNECTED';
export const DOUYIN_SEND_UNCONFIRMED = 'DOUYIN_SEND_UNCONFIRMED';

const PIGEON_API = 'https://pigeon.jinritemai.com';
const MERCHANT_ORIGIN = 'https://fxg.jinritemai.com';
const ORDER_ID_RE = /^\d{15,25}$/;
const KNOWN_ORDER_STATUS = ['待付款', '待发货', '待发货', '已发货', '已完成', '已关闭'];

export class DouyinTransportError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const dict = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = v => (typeof v === 'string' ? v.trim() : '');
const idStr = v => (typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : str(v));

const BOUNDED_JS = `async (promise, ms) => {
  let timer;
  try {
    return await Promise.race([Promise.resolve(promise), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('IM timeout')), ms);
    })]);
  } finally { clearTimeout(timer); }
}`;

export function buildDouyinGoOnlineScript() {
  const url = `${PIGEON_API}/backstage/uponlineservice?biz_type=4&_pms=1`;
  return `(() => new Promise(resolve => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', ${JSON.stringify(url)}, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
    xhr.onerror = xhr.ontimeout = () => resolve({ status: -1, text: '' });
    xhr.send('{}');
  }))()`;
}

export function buildDouyinReadScript(pageNo) {
  const url = new URL('/chat/api/backstage/conversation/get_current_conversation_list', PIGEON_API);
  url.search = new URLSearchParams({
    biz_type: '4', PIGEON_BIZ_TYPE: '2', pageNo: String(pageNo),
    pageSize: String(DOUYIN_RECEPTION_PAGE_SIZE), _pms: '1', device_platform: 'web', FUSION: 'true',
  }).toString();
  return `(() => new Promise(resolve => {
    if (location.origin !== ${JSON.stringify(DOUYIN_WORKSPACE_ORIGIN)}) {
      resolve({ status: 0, responseUrl: location.href, text: '' }); return;
    }
    const req = new XMLHttpRequest();
    req.open('GET', ${JSON.stringify(url.href)}, true);
    req.withCredentials = true;
    req.timeout = 8000;
    req.setRequestHeader('Accept', 'application/json, */*');
    req.onload = () => resolve({ status: req.status, responseUrl: req.responseURL, text: req.responseText });
    req.onerror = req.ontimeout = req.onabort = () => resolve({ status: 0, responseUrl: '', text: '' });
    req.send();
  }))()`;
}

export function buildDouyinPrepareScript(conversationId, token) {
  return `(async () => {
    if (location.origin !== ${JSON.stringify(DOUYIN_WORKSPACE_ORIGIN)}) return { state: 'not-ready' };
    const bounded = ${BOUNDED_JS};
    const im = window.__monaGlobalStore?.data?.initContextData?.im;
    if (!im || typeof im.getConversation !== 'function' || typeof im.sendText !== 'function') return { state: 'not-ready' };
    const target = ${JSON.stringify(String(conversationId))};
    try {
      await bounded(im.initialized, 12000);
      if (im.initialStatus !== 'succeed') return { state: 'not-ready' };
      const existing = await bounded(im.getConversation(target), 8000);
      if (!existing || String(existing.id || existing.securityConversationId || '') !== target) return { state: 'missing-conversation' };
    } catch { return { state: 'not-ready' }; }
    window.__faiDouyinPrepared = { im, target, token: ${JSON.stringify(token)} };
    return { state: 'ready' };
  })()`;
}

export function buildDouyinSendScript(token, buyerId, text) {
  return `(async () => {
    if (location.origin !== ${JSON.stringify(DOUYIN_WORKSPACE_ORIGIN)}) return { state: 'not-ready' };
    const prepared = window.__faiDouyinPrepared;
    const im = window.__monaGlobalStore?.data?.initContextData?.im;
    if (!prepared || prepared.token !== ${JSON.stringify(token)} || prepared.im !== im ||
        im?.initialStatus !== 'succeed' || typeof im.sendText !== 'function') return { state: 'not-ready' };
    delete window.__faiDouyinPrepared;
    const bounded = ${BOUNDED_JS};
    try {
      const sent = await bounded(im.sendText(prepared.target, ${JSON.stringify(text)}, {
        security_receiver_id: ${JSON.stringify(String(buyerId))}
      }), 25000);
      const id = sent?.serverId != null ? String(sent.serverId).trim() : '';
      if (!/^[1-9][0-9]*$/.test(id) || ![3, 4].includes(sent?.flightStatus) ||
          (sent.conversationId && String(sent.conversationId) !== prepared.target)) return { state: 'unconfirmed' };
      return { state: 'sent', id, clientId: String(sent.originExt?.['s:client_message_id'] || '') };
    } catch { return { state: 'unconfirmed' }; }
  })()`;
}

function classifySender(ext, kind, hasSender) {
  const bizRole = str(ext['s:sender_biz_role']);
  const senderRole = idStr(ext.sender_role) || idStr(ext.im_sender_role);
  const source = str(ext.biz_sender).toLowerCase();
  const systemHint = String(ext.systemHint ?? '').toLowerCase();
  const clientId = str(ext['s:client_message_id']);
  let senderInfo = dict(ext.biz_sender_info);
  if (typeof ext.biz_sender_info === 'string') {
    try { senderInfo = dict(JSON.parse(ext.biz_sender_info)); } catch { /* ignore */ }
  }
  const senderKind = str(senderInfo.biz_role_type).toLowerCase();
  const buyer = bizRole === 'Buyer' || (!bizRole && ['1', '3'].includes(senderRole));
  const staff = bizRole === 'CurrentServer' || senderRole === '2' || senderKind === 'cs';
  const buyerOrStaff = buyer || staff;
  if (
    source === 'robot' || source === 'system' || senderKind === 'robot' || senderKind === 'llm' ||
    senderRole === '4' || !['', '0', 'false'].includes(systemHint) ||
    /^(?:template_card|allocated_service|system_hint|customer_enter_from_.*)$/.test(kind) ||
    /(?:_Welcome_|_ServiceForYou_)$|llm_process_text|AI_WELCOME/.test(clientId)
  ) return { direction: 'system', buyerOrStaff };
  return { direction: staff ? 'merchant' : buyer && hasSender ? 'buyer' : 'system', buyerOrStaff };
}

function normalizeMessage(raw) {
  const item = dict(raw);
  const body = dict(item.messageBody);
  const ext = dict(body.ext);
  const rawKind = str(ext.type).toLowerCase();
  const senderIds = new Set([body.securityOSender, body.securitySender, ext.security_sender_id].map(idStr).filter(Boolean));
  const senderId = senderIds.size === 1 ? senderIds.values().next().value : '';
  const { direction, buyerOrStaff } = classifySender(ext, rawKind, Boolean(senderId));
  const buryOrderId = idStr(ext.bury_order_id);
  const markerOrderId = /(?:^|_)ACK_ORDER_ADDRESS_(\d{15,25})(?:_|$)/.exec(str(ext.req_id))?.[1];
  const cardOrderId = rawKind === 'template_card' && !buyerOrStaff && senderIds.size < 2 && buryOrderId && buryOrderId === markerOrderId ? buryOrderId : '';
  const kind = rawKind === 'file_image' ? 'image'
    : (cardOrderId || ['order_card', 'use_send_order', 'user_send_order'].includes(rawKind)) ? 'order'
      : rawKind || (String(body.msgType) === '1000' ? 'text' : 'unsupported');
  const serverId = idStr(item.serverMessageId);
  const id = serverId || idStr(ext.message_logid);
  const rawTs = Number(body.createTime);
  const at = rawTs >= 1e15 ? Math.floor(rawTs / 1000) : rawTs < 1e12 ? rawTs * 1000 : rawTs;
  const content = str(body.content);
  const orderId = cardOrderId || (kind === 'order' && direction === 'buyer' ? idStr(ext.order_id) : '');
  const imageUrl = str(ext.imageUrl);
  if (!id || !Number.isFinite(at) || at <= 0 || (!content && !orderId && !imageUrl)) return null;
  return {
    id, serverId, clientId: str(ext['s:client_message_id']),
    senderId, receiverId: idStr(ext.security_receiver_id),
    nickname: str(ext.nickname) || str(ext.uname) || str(ext.nick_name),
    direction, kind, content, at,
    ...(idStr(ext.product_id) ? {productId:idStr(ext.product_id)} : {}),
    ...(idStr(ext.sku_id) ? {skuId:idStr(ext.sku_id)} : {}),
    ...(orderId ? { orderId } : {}),
    ...(/^https?:\/\//i.test(imageUrl) ? { imageUrl } : {}),
  };
}

export function parseDouyinReceptionPage(raw, collected = 0, pageSize = DOUYIN_RECEPTION_PAGE_SIZE) {
  if (raw.status === 401 || /login|passport/i.test(String(raw.responseUrl ?? '').split('?')[0])) {
    throw new DouyinTransportError(DOUYIN_LOGIN_REQUIRED, '飞鸽登录已失效，请重新登录店铺');
  }
  if (raw.status !== 200) {
    throw new DouyinTransportError(DOUYIN_DISCONNECTED, `飞鸽会话列表连接失败${raw.status > 0 ? `（HTTP ${raw.status}）` : ''}`);
  }
  let payload;
  try {
    const safe = String(raw.text ?? '').replace(
      /("(?:parentConShortId|serverMessageId|bizConversationId|pigeonUid|securityPigeonUid|securityOSender|securitySender|security_sender_id|security_receiver_id|order_id|bury_order_id|message_logid)"\s*:\s*)(\d{16,})(?=\s*[,}\]])/g,
      '$1"$2"',
    );
    payload = dict(JSON.parse(safe));
  } catch {
    throw new DouyinTransportError(DOUYIN_DISCONNECTED, '飞鸽会话列表返回了无法读取的结果');
  }
  if (String(payload.code) === '10005') throw new DouyinTransportError(DOUYIN_LOGIN_REQUIRED, '飞鸽登录已失效，请重新登录店铺');
  if (String(payload.code) === '10021') throw new DouyinTransportError(DOUYIN_DISCONNECTED, '飞鸽客服已离线，请在飞鸽工作台上线');
  if (String(payload.code) !== '0' || !Array.isArray(payload.data)) {
    const code = idStr(payload.code);
    throw new DouyinTransportError(DOUYIN_DISCONNECTED, `飞鸽会话列表读取失败${code && /^\d+$/.test(code) ? `（平台返回 ${code}）` : ''}`);
  }
  const targets = new Map();
  const events = [];
  for (const row of payload.data.map(dict)) {
    const conversationId = idStr(row.parentConShortId);
    const sdkConversationId = idStr(row.securityBizConversationId);
    if (!conversationId || !Array.isArray(row.msgList)) continue;
    const msgs = row.msgList.map(normalizeMessage).filter(Boolean);
    const buyerIds = new Set(msgs.map(m => (m.direction === 'buyer' ? m.senderId : m.direction === 'merchant' ? m.receiverId : '')).filter(Boolean));
    const buyerId = idStr(row.securityPigeonUid) || (buyerIds.size === 1 ? buyerIds.values().next().value : '');
    if (!buyerId) continue;
    if (sdkConversationId) targets.set(conversationId, { buyerId, sdkConversationId });
    const buyerName = msgs.find(m => m.direction === 'buyer' && m.senderId === buyerId && m.nickname)?.nickname || '';
    for (const m of msgs) {
      const direction = m.direction === 'buyer' && m.senderId !== buyerId ? 'system' : m.direction;
      events.push({
        serverId: m.serverId, clientId: m.clientId,
        message: {
          id: m.id, conversationId, buyerId, buyerName, direction, kind: m.kind, content: m.content, at: m.at,
          ...(m.productId ? {productId:m.productId} : {}),
          ...(m.skuId ? {skuId:m.skuId} : {}),
          ...(m.orderId && m.direction === direction && (direction === 'buyer' || m.senderId !== buyerId) ? { orderId: m.orderId } : {}),
          ...(m.imageUrl ? { imageUrl: m.imageUrl } : {}),
        },
      });
    }
  }
  const count = payload.data.length;
  const total = Number(payload.total);
  const more = count > 0 && (Number.isFinite(total) ? collected + count < total : count >= pageSize);
  return { events, targets, count, more };
}

export function parseDouyinOrder(raw, expectedId) {
  const row = dict(raw);
  const oid = idStr(row.shop_order_id ?? row.order_id);
  if (!expectedId || !ORDER_ID_RE.test(oid) || oid !== expectedId) return null;
  const info = dict(row.order_status_info);
  const code = Number(row.order_status ?? -1);
  const status = str(info.order_status_text) || str(row.status_text) || str(row.order_status_text) || KNOWN_ORDER_STATUS[code] || '待核实';
  if (code === 5 || /退款完成|已退款|已关闭|交易关闭|已取消|售后已结束/.test(status)) return null;
  const products = Array.isArray(row.product_item) ? row.product_item : [];
  const amount = row.actual_pay_amount ?? row.pay_amount;
  const shipping = dict(row.latest_logistic_info ?? row.logistics_info ?? row);
  return {
    orderId: expectedId, verified: true, status,
    productName: [...new Set(products.map(p => str(dict(p).product_name) || str(dict(p).title)).filter(Boolean))].join('、'),
    paidCents: amount != null && amount !== '' && Number.isFinite(Number(amount)) ? Number(amount) : null,
    trackingNumber: str(shipping.tracking_number) || str(shipping.tracking_no) || str(shipping.logistics_code),
    carrier: str(shipping.carrier_name) || str(shipping.logistics_company) || str(shipping.company_name) || str(shipping.company_code),
  };
}

export async function fetchDouyinOrder(cookieHeader, orderId, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (!ORDER_ID_RE.test(String(orderId ?? ''))) throw new Error('订单号格式无效');
  const url = new URL('/api/order/searchlist', MERCHANT_ORIGIN);
  url.search = new URLSearchParams({
    order_id: orderId, page: '0', pageSize: '20', tab: 'all', order_by: 'create_time', order: 'desc',
    source: 'shop_order_view_upgrade', appid: '1', _bid: 'ffa_order', aid: '4272',
  }).toString();
  const mergedSignal = signal ? AbortSignal.any([AbortSignal.timeout(15000), signal]) : AbortSignal.timeout(15000);
  const res = await fetchImpl(url.href, {
    headers: { accept: 'application/json', referer: `${MERCHANT_ORIGIN}/ffa/morder/order/list`, cookie: cookieHeader },
    signal: mergedSignal,
  });
  if (!res.ok) throw new Error(`抖店订单查询失败（HTTP ${res.status}）`);
  const data = dict(await res.json());
  if (Number(data.st ?? data.code ?? -1) !== 0 || !Array.isArray(data.data)) {
    throw new Error('抖店没有返回有效订单列表，请检查店铺登录状态');
  }
  return data.data.map(r => parseDouyinOrder(r, orderId)).find(Boolean) ?? null;
}

export async function readDouyinReceptionOrders(buyerId, history, getOrder) {
  const recent = [...history].reverse().filter(m => !buyerId || m.buyerId === buyerId || m.customerUid === buyerId);
  const ids = [...new Set(recent.flatMap(m => {
    const oid = m.orderId ?? (m.rawContent && ORDER_ID_RE.test(String(m.rawContent)) ? String(m.rawContent) : '');
    return (m.kind === 'order' || m.msgType === 'order') && oid && ORDER_ID_RE.test(oid) ? [oid] : [];
  }))].slice(0, 8);
  const found = [];
  for (const id of ids) {
    const order = await getOrder(id);
    if (order?.orderId === id) found.push(order);
  }
  const supplied = new Set(recent.flatMap(m =>
    (m.direction === 'buyer' || m.direction === 'in') && (m.kind === 'text' || m.msgType === 'text')
      ? (String(m.content ?? '').match(/(?<!\d)\d{15,25}(?!\d)/g) ?? []) : []));
  for (const id of ids) supplied.delete(id);
  return found.concat([...supplied].slice(0, 8 - found.length).map(orderId => ({
    orderId, verified: false, status: '买家提供，待人工核对', productName: '', paidCents: null, trackingNumber: '', carrier: '',
  })));
}
