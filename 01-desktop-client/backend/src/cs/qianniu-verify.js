import { parseCookieInput } from './cs-shop-store.js';

export const QIANNIU_LOGIN_URL = 'https://login.taobao.com/member/login.jhtml?from=site&appkey=24585574';
const SOLD_URL = 'https://trade.taobao.com/trade/itemlist/asyncSold.htm?event_submit_do_query=1&_input_charset=utf8';
const REQUIRED_COOKIES = ['unb', 'cookie2', 'sgcookie'];

export const QIANNIU_SWITCH_TO_PASSWORD_JS = `(() => {
  if (document.querySelector('#fm-login-password, input[name="password"], input[type="password"]')) return 'already';
  const nodes = [...document.querySelectorAll('a,button,div,span,li')];
  const hit = nodes.find(e => /密码登录|账号密码登录|账号登录|子账号登录|员工账号|子账号/.test((e.textContent || '').trim())
    && e.offsetParent !== null && (e.textContent || '').trim().length <= 12);
  if (hit) { hit.click(); return 'clicked'; }
  return 'none';
})()`;

const BASE_HEADERS = {
  'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
  'origin': 'https://myseller.taobao.com',
  'referer': 'https://myseller.taobao.com/home.htm/trade-platform/tp/sold',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.205 Safari/537.36',
};

function decodeGb(buffer) {
  try {
    return new TextDecoder('gb18030').decode(buffer);
  } catch {
    return Buffer.from(buffer).toString('latin1');
  }
}

function decodeNick(raw) {
  if (!raw) return '';
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function buildSoldBody(pageNo, pageSize, rateStatus) {
  return new URLSearchParams({
    isQnNew: 'true', isHideNick: 'true', prePageNo: '1', sifg: '0',
    action: 'itemlist/SoldQueryAction', close: '0', pageNum: String(pageNo),
    tabCode: 'success', useCheckcode: 'false', errorCheckcode: 'false',
    payDateBegin: '0', rateStatus, buyerNick: '', orderStatus: 'SUCCESS',
    pageSize: String(pageSize), dateEnd: '0', endTimeBegin: '0', endTimeEnd: '0',
    rxOldFlag: '0', rxSendFlag: '0', dateBegin: '0', tradeTag: '0',
    rxHasSendFlag: '0', auctionType: '0', sellerNick: '',
    notifySendGoodsType: 'ALL', sellerMemoFlag: '0', useOrderInfo: 'false',
    logisticsService: 'ALL', o2oDeliveryType: 'ALL', rxAuditFlag: '0',
    queryOrder: 'desc', holdStatus: '0', rxElectronicAuditFlag: '0',
    queryMore: 'false', payDateEnd: '0', rxWaitSendflag: '0', sellerMemo: '0',
    rxElectronicAllFlag: '0', rxSuccessflag: '0', unionSearchTotalNum: '0',
    refund: 'ALL', unionSearchPageNum: '0', unionSearch: '775031155644',
    yushouStatus: 'ALL', deliveryTimeType: 'ALL', payMethodType: 'ALL',
    orderType: 'ALL', appName: 'ALL', isRiskOrder: '0',
  }).toString();
}

export async function fetchQianniuSoldOrders(cookieHeader, {
  pageNo = 1, pageSize = 15, rateStatus = 'I_HAS_NOT_COMMENT', fetchImpl = globalThis.fetch,
} = {}) {
  const res = await fetchImpl(SOLD_URL, {
    method: 'POST',
    headers: { ...BASE_HEADERS, cookie: cookieHeader },
    body: buildSoldBody(pageNo, pageSize, rateStatus),
    signal: AbortSignal.timeout(20000),
  });
  if (res.status !== 200) {
    throw new Error(`千牛订单接口返回 HTTP ${res.status}（Cookie 可能已过期）`);
  }
  const text = decodeGb(await res.arrayBuffer());
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error('千牛订单接口响应解析失败（Cookie 可能已过期或被重定向到登录页）'); }
  if (data?.error?.message) throw new Error(`千牛订单接口错误: ${String(data.error.message)}`);

  const list = (data?.mainOrders ?? []).map(o => ({
    orderId: String(o.id ?? ''),
    buyerNick: String(o.buyer?.nick ?? ''),
    buyerEncodeId: String(o.buyer?.encodeId ?? ''),
    phone: String(o.buyer?.phoneNum ?? ''),
    itemTitle: String(o.subOrders?.[0]?.itemInfo?.title ?? '').replace(/<[^>]+>/g, ''),
    amount: Number(o.subOrders?.[0]?.priceInfo?.realTotal ?? 0),
    createTime: String(o.orderInfo?.createTime ?? ''),
  }));
  return {
    list,
    total: Number(data?.page?.totalNumber ?? 0),
    totalPage: Number(data?.page?.totalPage ?? 0),
  };
}

export async function verifyQianniuCookies(cookieInput, { fetchImpl = globalThis.fetch, fallbackShopName = '' } = {}) {
  const parsed = parseCookieInput(cookieInput);
  const missing = REQUIRED_COOKIES.filter(name => !parsed.cookiesMap[name]);
  if (missing.length) {
    throw new Error(`千牛 Cookie 缺少关键字段（${missing.join(', ')}），请重新登录或粘贴完整 Cookie`);
  }
  await fetchQianniuSoldOrders(parsed.cookieHeader, { pageNo: 1, pageSize: 1, rateStatus: 'ALL', fetchImpl });
  const unb = String(parsed.cookiesMap.unb).trim();
  const nick = decodeNick(parsed.cookiesMap.lgc || parsed.cookiesMap._nk_ || parsed.cookiesMap.tracknick);
  const resolvedName = fallbackShopName.trim() || nick || `千牛店铺 ${unb}`;
  return {
    platformShopId: unb,
    platformUserId: unb,
    accountName: nick || resolvedName,
    shopName: resolvedName,
    shopLogo: '',
  };
}
