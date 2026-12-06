import { PDD_ORIGIN } from './pdd-http.js';

const CHAT_REFERER = `${PDD_ORIGIN}/chat-merchant/index.html`;
const NOTE_UPDATE_URL = `${PDD_ORIGIN}/pizza/order/noteTag/update`;
const NOTE_QUERY_URL = `${PDD_ORIGIN}/pizza/order/noteTag/query`;
const REMARK_TAG_QUERY_URL = `${PDD_ORIGIN}/pizza/order/remarkTag/query`;
const PIZZA_OK_CODE = 1000000;

export const isPizzaOk = body => Boolean(body && (body.success === true || Number(body.errorCode) === PIZZA_OK_CODE));
export const isOrderSn = sn => /^\d{6}-\d{15}$/.test(String(sn ?? '').trim());
const noteReferer = orderSn => `${PDD_ORIGIN}/orders/detail?sn=${encodeURIComponent(orderSn)}`;

export async function getPddOrderNote(client, orderSn) {
  const sn = String(orderSn ?? '').trim();
  if (!isOrderSn(sn)) return { success: false, note: null, tag: null, tagName: null, error_msg: '订单号格式不正确' };
  const resp = await client.request('POST', NOTE_QUERY_URL, {
    injectAntiContent: true,
    headers: { referer: noteReferer(sn), origin: PDD_ORIGIN },
    body: { orderSn: sn },
  });
  if (!isPizzaOk(resp)) {
    return { success: false, note: null, tag: null, tagName: null, error_msg: String(resp?.errorMsg ?? resp?.msg ?? '备注读取失败') };
  }
  const r = resp?.result ?? {};
  return {
    success: true,
    note: typeof r.remark === 'string' ? r.remark : (typeof r.note === 'string' ? r.note : null),
    tag: r.remarkTag !== undefined && r.remarkTag !== null && String(r.remarkTag) !== '' ? String(r.remarkTag) : null,
    tagName: typeof r.remarkTagName === 'string' && r.remarkTagName ? r.remarkTagName : null,
  };
}

export async function listPddRemarkTags(client) {
  const resp = await client.request('POST', REMARK_TAG_QUERY_URL, {
    injectAntiContent: true,
    headers: { referer: `${PDD_ORIGIN}/orders/list`, origin: PDD_ORIGIN },
    body: {},
  });
  if (!isPizzaOk(resp)) {
    return { success: false, tags: [], error_msg: String(resp?.errorMsg ?? resp?.msg ?? '旗帜字典读取失败') };
  }
  const raw = Array.isArray(resp?.result) ? resp.result : (Array.isArray(resp?.result?.remarkTagList) ? resp.result.remarkTagList : []);
  const tags = raw.map(t => ({
    code: String(t?.code ?? t?.remarkTag ?? t?.id ?? ''),
    label: String(t?.label ?? t?.name ?? t?.remarkTagName ?? ''),
  })).filter(t => t.code && t.label);
  return { success: true, tags };
}

export async function updatePddOrderNote(client, orderSn, { remark = null, remarkTag = null, remarkTagName = null } = {}) {
  const sn = String(orderSn ?? '').trim();
  if (!isOrderSn(sn)) return { success: false, error_msg: '订单号格式不正确，无法写备注' };
  const resp = await client.request('POST', NOTE_UPDATE_URL, {
    injectAntiContent: true,
    headers: { referer: noteReferer(sn), origin: PDD_ORIGIN },
    body: {
      orderSn: sn,
      remark: remark && String(remark).trim() ? String(remark).trim() : null,
      remarkTag: remarkTag && String(remarkTag).trim() ? String(remarkTag).trim() : null,
      remarkTagName: remarkTagName && String(remarkTagName).trim() ? String(remarkTagName).trim() : null,
      chatReferer: CHAT_REFERER,
    },
  });
  if (!isPizzaOk(resp)) {
    return { success: false, error_msg: String(resp?.errorMsg ?? resp?.msg ?? '备注写入失败') };
  }
  return { success: true };
}
