import { invokeCsChat, sanitizeModelReply } from '../cs/cs-llm-bridge.js';
import { readCsShopCredentials } from '../cs/cs-shop-store.js';
import { PddSendMessage } from '../cs/pdd-cs-api.js';
import { PDD_ORIGIN, PddHttpClient } from '../cs/pdd-http.js';
import { createQianniuImClient } from '../cs/qianniu-im-protocol.js';
import { fetchQianniuSoldOrders } from '../cs/qianniu-verify.js';
import { cleanReviewReply } from './ops-review-ai.js';
import { deliverOnce } from './ops-delivery.js';
import { listBlacklistedBuyerUids } from './ops-parity-store.js';
import { markOpsInviteStatus, upsertOpsInvites } from './ops-store.js';

const HARD_RULES = [
  { name: '返现/返款', pattern: /返现|返红包|返您|返你|返款|返差价|退款给|退差/i },
  { name: '现金/红包/转账', pattern: /红包|现金|转账|打款|微信支付|支付宝|零钱/i },
  { name: '赠品换评', pattern: /送您|送你|赠品|加赠|补发.*评价|免单|(?:评价|好评).*送/i },
  { name: '刷单/佣金', pattern: /刷单|佣金|任务|代刷|补单/i },
];

const SOFT_RULES = [
  { name: '要求好评', pattern: /好评|给个好评|点个好评|打个好评|好评哦/i },
  { name: '指定星级', pattern: /五星|5星|五颗星|五个星|满星|全星|点亮五颗/i },
  { name: '指定评价内容', pattern: /(?:评价|评论).*(?:写|说|提到|带上).*(?:好|满意|推荐)|晒图|带图评价|截图/i },
];

const WARN_RULES = [
  { name: '含链接', pattern: /https?:\/\//i },
  { name: '含联系方式', pattern: /微信|weixin|wx[:：]|加我|电话|手机号|1[3-9]\d{9}/i },
  { name: '语气过强', pattern: /必须|一定要|务必|马上|立刻/ },
  { name: '表情过多', pattern: /\[[^\]]{1,6}\](?:.*\[[^\]]{1,6}\]){3,}/ },
];

export const describeInviteRules = () => ({
  hard: HARD_RULES.map(r => r.name),
  soft: SOFT_RULES.map(r => r.name),
  warn: WARN_RULES.map(r => r.name),
});

export function checkInviteCopy(text, strict = true) {
  const value = String(text ?? '').trim();
  const violations = [];
  const warnings = [];
  if (!value) return { ok: false, violations: ['文案为空'], warnings };
  if (value.length < 8) violations.push('文案过短（至少 8 字）');
  if (value.length > 500) violations.push('文案过长（最多 500 字）');
  for (const r of HARD_RULES) if (r.pattern.test(value)) violations.push(`[硬拦截] ${r.name}`);
  for (const r of SOFT_RULES) {
    if (!r.pattern.test(value)) continue;
    if (strict) violations.push(`[规则] ${r.name}`);
    else warnings.push(r.name);
  }
  for (const r of WARN_RULES) if (r.pattern.test(value)) warnings.push(r.name);
  return { ok: violations.length === 0, violations, warnings };
}

export function renderInviteTemplate(template, vars = {}) {
  return String(template ?? '')
    .replace(/\{\{\s*nickname\s*\}\}/g, vars.nickname || '亲')
    .replace(/\{\{\s*product\s*\}\}/g, vars.product || '商品')
    .trim();
}

export async function collectPlatformInvites({ db, vault, workspaceId, shop, fetchImpl = globalThis.fetch }) {
  const creds = await readCsShopCredentials(db, vault, workspaceId, shop.id);
  if (!creds.count) throw new Error('该店铺尚未登录或导入 Cookie');
  let orders = [];
  if (shop.platform === 'qianniu') {
    const res = await fetchQianniuSoldOrders(creds.cookieHeader, { pageNo: 1, pageSize: 20, rateStatus: 'I_HAS_NOT_COMMENT', fetchImpl });
    orders = res.list.map(o => ({
      orderId: o.orderId, buyerUid: o.buyerEncodeId, buyerNick: o.buyerNick, buyerEncodeId: o.buyerEncodeId, productName: o.itemTitle,
    }));
  } else if (shop.platform === 'douyin') {
    const url = new URL('/api/order/searchlist', 'https://fxg.jinritemai.com');
    url.search = new URLSearchParams({
      page: '0', pageSize: '20', order_by: 'create_time', order: 'desc',
      tab: 'received', order_status: 'received', source: 'shop_order_view_upgrade',
    }).toString();
    const res = await fetchImpl(url.href, {
      headers: { cookie: creds.cookieHeader, accept: 'application/json', referer: 'https://fxg.jinritemai.com/ffa/morder/order/list' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`抖店订单采集失败（HTTP ${res.status}）`);
    const json = await res.json();
    if (Number(json.st ?? json.code ?? -1) !== 0) throw new Error(`抖店订单接口异常：${String(json.msg ?? '')}`);
    orders = (Array.isArray(json.data) ? json.data : []).map(r => ({
      orderId: String(r.shop_order_id ?? r.order_id ?? ''),
      buyerUid: String(r.user_id ?? ''),
      buyerNick: String(r.user_nickname ?? ''),
      productName: String(r.product_item?.[0]?.product_name ?? ''),
    })).filter(o => o.orderId);
  } else {
    const client = new PddHttpClient({ shopId: shop.id, cookies: creds.cookiesMap, fetchImpl });
    const now = Math.floor(Date.now() / 1000);
    const body = await client.request('POST', `${PDD_ORIGIN}/mangkhit/mms/recentOrderList`, {
      injectAntiContent: true,
      headers: { referer: `${PDD_ORIGIN}/orders/list?msfrom=mms_sidenav`, origin: PDD_ORIGIN },
      body: {
        orderSn: '', orderType: 0, afterSaleType: 0, remarkStatus: -1, urgeShippingStatus: -1,
        groupStartTime: now - 30 * 86400, groupEndTime: now, pageNumber: 1, pageSize: 20, sortType: 10,
        hideRegionBlackDelayShipping: false, mobile: '',
      },
    });
    const rawList = body?.result?.pageItems ?? body?.result?.orders ?? [];
    orders = (Array.isArray(rawList) ? rawList : []).map(o => ({
      orderId: String(o.order_sn ?? o.orderSn ?? ''),
      buyerUid: String(o.uid ?? o.customer_uid ?? ''),
      buyerNick: String(o.receive_name ?? o.nickname ?? ''),
      productName: String(o.goods_name ?? ''),
    })).filter(o => o.orderId);
  }
  const blocked = await listBlacklistedBuyerUids(db, shop.id);
  const filtered = orders.filter(o => !o.buyerUid || !blocked.has(String(o.buyerUid)));
  const collected = await upsertOpsInvites(db, workspaceId, shop.id, shop.platform, filtered);
  return { scanned: orders.length, collected, blocked: orders.length - filtered.length };
}

export async function draftInviteWithAi(providers, { workspaceId, modelId, invite, shopName = '', template = '' }) {
  const system = [
    `你是「${shopName || '本店'}」店主，正在向已收货买家发送合规使用回访与温和评价邀请（60-110字）。`,
    '必须先关心收货/使用体验并留出售后沟通口子，再自然邀请分享真实体验。',
    '严禁出现：返现、红包、转账、送赠品、刷单、要求好评、指定五星/五颗星、要求晒图或指定评价内容、外链或微信号。',
  ].join('\n');
  const user = [
    `平台：${invite.platform}`,
    `买家：${invite.buyerNick || '亲'}`,
    `购买商品：${invite.productName || '本店宝贝'}`,
    template ? `店主偏好模板：${renderInviteTemplate(template, { nickname: invite.buyerNick, product: invite.productName })}` : '',
  ].filter(Boolean).join('\n');
  const resp = await invokeCsChat(providers, {
    workspaceId, modelId,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  });
  const text = cleanReviewReply(resp.text);
  const verdict = checkInviteCopy(text, true);
  if (!verdict.ok) throw new Error(`AI 邀评文案未通过合规闸门：${verdict.violations.join('、')}`);
  return { text, verdict, model: resp.modelName };
}

export async function sendInviteMessage({
  db, req, vault, workspaceId, shop, invite, content, dailyLimit = 30,
  fetchImpl = globalThis.fetch, wsFactory, pddSenderFactory, qnClientFactory, douyinSend,
}) {
  const verdict = checkInviteCopy(content, true);
  if (!verdict.ok) throw new Error(`邀评文案合规拦截：${verdict.violations.join('、')}`);
  if (shop.platform==='douyin' && !douyinSend) throw new Error('抖店发信通道未连接');
  if (!['pdd','douyin','qianniu'].includes(shop.platform) || (shop.platform==='pdd' && !invite.buyerUid)) throw new Error('无法定位目标会话');

  const creds = await readCsShopCredentials(db, vault, workspaceId, shop.id);
  if (!creds.count) throw new Error('该店铺尚未登录或导入 Cookie');

  const send = async()=>{
    let messageId = '';
    if (shop.platform === 'qianniu') {
      if (!invite.buyerEncodeId && !invite.buyerUid) throw new Error('千牛订单缺少买家加密 ID，无法定位会话');
      const client = qnClientFactory
        ? qnClientFactory({ cookieHeader: creds.cookieHeader })
        : createQianniuImClient({ cookieHeader: creds.cookieHeader, fetchImpl, wsFactory });
      await client.connect();
      try {
        const conv = await client.resolveConversation(invite.buyerEncodeId || invite.buyerUid);
        messageId = await client.sendText(conv.cid, conv.peer, content.trim());
        if (!messageId) throw new Error('回执不完整');
      } finally {
        client.close?.();
      }
    } else if (shop.platform === 'pdd') {
      if (!invite.buyerUid) throw new Error('拼多多订单缺少买家 UID，无法直接发起会话');
      const sender = pddSenderFactory
        ? pddSenderFactory(creds)
        : new PddSendMessage(new PddHttpClient({ shopId: shop.id, cookies: creds.cookiesMap, fetchImpl }));
      const r = await sender.sendText(invite.buyerUid, content.trim());
      if (r?.success!==true) throw new Error(r?.error_msg || '拼多多邀评发送失败');
      messageId = String(r.msgId ?? r.data?.result?.msg_id ?? '');
    } else if (shop.platform === 'douyin') {
      const r = await douyinSend({ shop, invite, text: content.trim(), creds });
      if (!r?.id || r.success===false) throw new Error('回执不完整');
      messageId = String(r.id);
    }
    return {ok:true,messageId};
  };
  return deliverOnce({db,req,shop,target:invite,kind:'invite',dailyLimit,send,
    commit:async(tx,receipt)=>({...receipt,invite:await markOpsInviteStatus(tx,workspaceId,invite.id,{status:'sent',content:content.trim()})})});
}
