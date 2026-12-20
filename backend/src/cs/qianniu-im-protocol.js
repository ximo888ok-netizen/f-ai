import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { WebSocket as UndiciWebSocket } from 'undici';

export const SELLER_IM_APPKEY = '8d61cc42f808efef5d0b87a4a044065e';
const MTOP_WEB_APPKEY = '12574478';
const MTOP_GATEWAY = 'https://h5api.m.taobao.com/h5';
const WSS_URL = 'wss://wss-cntaobao.dingtalk.com/';
const IM_ORIGIN = 'https://market.m.taobao.com';
const DINGWEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 DingTalk(2.1.5) OS(Windows/10) Browser(Chrome/147.0.0.0) DingWeb/2.1.5 IMPaaS DingWeb/2.1.5';
const MTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.205 Safari/537.36';
const PUSH_URIS = new Set(['/s/sync', '/s/para', '/s/session/remove']);
const CID_RE = /(\d+)\.1-(\d+)\.1#([^@]+)@(.+)$/;
const ROLE_RE = /(\d+)\s*:\s*"?(seller|buyer)"?/g;

const md5 = s => createHash('md5').update(s, 'utf-8').digest('hex');
const dict = v => (v && typeof v === 'object' ? v : {});

function parseCookieJar(cookieHeader) {
  const jar = new Map();
  for (const kv of String(cookieHeader ?? '').split(';')) {
    const idx = kv.indexOf('=');
    if (idx > 0) jar.set(kv.slice(0, idx).trim(), kv.slice(idx + 1).trim());
  }
  return jar;
}

export function createMtopClient({ cookieHeader, fetchImpl = globalThis.fetch }) {
  const jar = parseCookieJar(cookieHeader);

  async function callMtop(api, data = {}, version = '1.0', method = 'GET') {
    const dataParam = JSON.stringify(data);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const tk = (jar.get('_m_h5_tk') ?? '').split('_')[0];
      const t = Date.now();
      const sign = md5(`${tk}&${t}&${MTOP_WEB_APPKEY}&${dataParam}`);
      const base = `${MTOP_GATEWAY}/${api}/${version}/?jsv=2.6.1&appKey=${MTOP_WEB_APPKEY}&t=${t}&sign=${sign}&api=${api}&v=${version}&ttid=11320@taobao_WEB_9.9.99&dataType=json&type=originaljson`;
      const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
      const headers = { cookie, referer: 'https://myseller.taobao.com/', origin: 'https://myseller.taobao.com', 'user-agent': MTOP_UA };
      const res = method === 'POST'
        ? await fetchImpl(base, {
            method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' },
            body: 'data=' + encodeURIComponent(dataParam), signal: AbortSignal.timeout(15000),
          })
        : await fetchImpl(`${base}&data=${encodeURIComponent(dataParam)}`, { headers, signal: AbortSignal.timeout(15000) });
      for (const sc of res.headers.getSetCookie?.() ?? []) {
        const m = sc.match(/^([^=]+)=([^;]*)/);
        if (m) jar.set(m[1], m[2]);
      }
      let json;
      try { json = await res.json(); } catch { throw new Error(`MTOP 响应解析失败（HTTP ${res.status}）`); }
      const ret = (json.ret ?? json.data?.ret ?? [''])[0] ?? '';
      if (ret.includes('TOKEN_EXOIRED') || ret.includes('TOKEN_EMPTY') || ret.includes('SESSION_EXPIRED')) continue;
      if (!ret.startsWith('SUCCESS')) throw new Error(`MTOP 接口错误 ${api}: ${ret}`);
      return json;
    }
    throw new Error(`MTOP 重试后仍失败 ${api}（Cookie 可能已过期）`);
  }

  async function mintImToken() {
    const did = `${randomBytes(16).toString('hex')}-${Date.now()}`;
    const res = await callMtop('mtop.taobao.login.token.get.h5', {
      domain: 'cntaobao', deviceId: did, locale: 'zh_CN', imAppKey: SELLER_IM_APPKEY,
    }, '2.0');
    const token = res?.data?.result?.accessToken;
    if (!token) throw new Error('IM 令牌获取失败：缺少 accessToken（Cookie 可能已过期）');
    return { token, did };
  }

  async function fetchOrderCounts() {
    const res = await callMtop('mtop.taobao.trade.order.nums.pc', {
      sourceApp: 'qianniuTrademanager',
      sellerCountEnum: '["wait_consign","consign_to_timeout","consign_already_timeout"]',
    }, '1.0', 'POST');
    const cm = res?.data?.countMap ?? {};
    return { waitConsign: cm.wait_consign ?? 0, consignToTimeout: cm.consign_to_timeout ?? 0, consignAlreadyTimeout: cm.consign_already_timeout ?? 0 };
  }

  return { callMtop, mintImToken, fetchOrderCounts };
}

function decodeCustomData(val) {
  if (typeof val !== 'string' || !val) return {};
  try { return dict(JSON.parse(Buffer.from(val.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8'))); }
  catch { return {}; }
}

export function parseQianniuImMessage(model) {
  const row = dict(model);
  const msg = dict(row.message ?? row);
  const messageId = String(msg.messageId ?? msg.uuid ?? '');
  const sender = dict(msg.sender);
  const senderUid = String(sender.uid ?? (typeof msg.sender === 'string' ? msg.sender : ''));
  if (!messageId || !senderUid) return null;
  const ext = dict(msg.extension);
  const content = dict(msg.content);
  const contentType = Number(content.contentType ?? 0);
  const custom = dict(content.custom);
  const customData = decodeCustomData(custom.data);
  const photo = dict(content.photo);
  let kind = 'card';
  let body = String(custom.summary ?? custom.title ?? '');
  let imageUrl = null;
  if (contentType === 1) {
    kind = 'text';
    body = String(dict(content.text).content ?? '');
  } else if (contentType === 101 && Number(custom.type ?? 0) === 7) {
    kind = 'image';
    body = body || '[图片]';
    imageUrl = typeof customData.url === 'string' ? customData.url : null;
  } else if (contentType === 2) {
    kind = 'image';
    body = body || '[图片]';
    const candidate = photo.url ?? photo.picUrl;
    imageUrl = typeof candidate === 'string' ? candidate : null;
  }
  return {
    messageId, cid: String(msg.cid ?? ''), senderUid,
    senderNick: String(ext.sender_nick ?? ''), kind, content: body, imageUrl,
    ...(typeof ext.itemId==='string' ? {productId:ext.itemId} : {}),
    ...(typeof ext.skuId==='string' ? {skuId:ext.skuId} : {}),
    createdAt: Number(msg.createAt ?? 0),
  };
}

export function parseQianniuConversation(value, myUid = '') {
  const wrapper = dict(dict(value).singleChatUserConversation);
  const conv = dict(wrapper.singleChatConversation);
  const cid = String(conv.cid ?? '');
  const pair = cid.match(CID_RE);
  if (!pair) return null;
  const roles = new Map();
  for (const m of String(dict(conv.extension).accountRoleMap ?? '').matchAll(ROLE_RE)) roles.set(m[1], m[2]);
  const bareMy = String(myUid).split('@')[0];
  const sellerUid = [...roles.entries()].find(([, r]) => r === 'seller')?.[0] ?? (pair[1] === bareMy ? pair[1] : pair[2] === bareMy ? pair[2] : '');
  if (!sellerUid) return null;
  const peerUid = sellerUid === pair[1] ? pair[2] : pair[1];
  const lastMessage = parseQianniuImMessage(wrapper.lastMessage);
  const buyerNick = lastMessage?.senderUid.split('@')[0] === peerUid ? lastMessage.senderNick : '';
  return { cid, peerUid, sellerUid, buyerNick, modifyTime: Number(wrapper.modifyTime ?? 0), lastMessage };
}

export function extractQianniuPushCids(frame) {
  const rows = Array.isArray(frame?.body?.syncPushPackage?.data) ? frame.body.syncPushPackage.data : [];
  const cids = new Set();
  for (const row of rows) {
    const encoded = dict(row).data;
    if (typeof encoded !== 'string') continue;
    try {
      const decoded = Buffer.from(encoded, 'base64').toString('utf-8');
      for (const m of decoded.matchAll(/(\d+\.1-\d+\.1#[^@\s"']+@[^\s"']+)/g)) cids.add(m[1]);
    } catch { /* skip malformed chunk */ }
  }
  return [...cids];
}

export function createQianniuImClient({ cookieHeader, fetchImpl = globalThis.fetch, wsFactory, heartbeatMs = 12000 }) {
  const mtop = createMtopClient({ cookieHeader, fetchImpl });
  const waiters = new Map();
  const pushListeners = new Set();
  const disconnectListeners = new Set();
  let ws = null;
  let seq = 0;
  let heartbeat = null;
  let closed = false;
  let myUid = '';

  const nextMid = () => `${++seq} 0`;
  const sendFrame = frame => {
    if (!ws || ws.readyState !== 1) throw new Error('impaas 未连接');
    ws.send(JSON.stringify(frame));
  };

  function cleanup(reason) {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    for (const w of waiters.values()) {
      clearTimeout(w.timer);
      w.reject(new Error(`impaas 连接中断：${reason}`));
    }
    waiters.clear();
    for (const fn of disconnectListeners) fn(reason);
  }

  function onFrame(raw) {
    let frame;
    try { frame = JSON.parse(String(raw)); } catch { return; }
    const headers = frame.headers ?? {};
    const key = String(headers.mid ?? '').split(' ')[0];
    if (headers['reg-uid']) myUid = String(headers['reg-uid']);
    const waiter = waiters.get(key);
    if (waiter) {
      waiters.delete(key);
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
      return;
    }
    if (frame.code != null || !PUSH_URIS.has(frame.lwp ?? '')) return;
    const ackHeaders = {};
    for (const k of ['app-key', 'mid', 'ua']) if (headers[k]) ackHeaders[k] = headers[k];
    try { sendFrame({ code: 200, headers: ackHeaders, body: {} }); } catch { /* ignore */ }
    for (const fn of pushListeners) fn(frame);
  }

  function rpc(uri, body, timeoutMs = 20000) {
    const mid = nextMid();
    const key = mid.split(' ')[0];
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(key); reject(new Error(`impaas RPC 超时：${uri}`)); }, timeoutMs);
      waiters.set(key, { resolve, reject, timer });
      try { sendFrame({ lwp: uri, headers: { mid }, body }); }
      catch (err) { clearTimeout(timer); waiters.delete(key); reject(err); }
    }).then(frame => {
      if (frame.code != null && frame.code !== 200) {
        throw new Error(`impaas RPC 失败 ${uri}：code=${frame.code} ${JSON.stringify(frame.body ?? {}).slice(0, 200)}`);
      }
      return frame;
    });
  }

  async function connect() {
    closed = false;
    const { token, did } = await mtop.mintImToken();
    const openWs = wsFactory ?? (u => new UndiciWebSocket(u, { headers: { origin: IM_ORIGIN, 'user-agent': DINGWEB_UA } }));
    ws = openWs(WSS_URL);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('impaas 连接超时')), 15000);
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(t); reject(new Error('impaas 连接失败')); }, { once: true });
    });
    ws.addEventListener('message', ev => onFrame(ev.data));
    ws.addEventListener('close', () => cleanup('连接已关闭'));
    ws.addEventListener('error', () => cleanup('连接异常'));
    heartbeat = setInterval(() => {
      if (!closed) try { sendFrame({ lwp: '/!', headers: { mid: nextMid() } }); } catch { /* ignore */ }
    }, heartbeatMs);
    heartbeat.unref?.();
    const mid = nextMid();
    const key = mid.split(' ')[0];
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 15000);
      waiters.set(key, { resolve: () => { clearTimeout(timer); resolve(); }, reject: () => { clearTimeout(timer); resolve(); }, timer });
      sendFrame({
        lwp: '/reg',
        headers: {
          'cache-header': 'app-key token ua wv', 'app-key': SELLER_IM_APPKEY, token, ua: DINGWEB_UA,
          dt: 'j', wv: 'im:3,au:3,sy:6', sync: '0,0;0;0;', did, mid,
        },
      });
    });
    if (!myUid) throw new Error('impaas 注册失败（未拿到 reg-uid，Cookie 可能已过期）');
  }

  async function resolveConversation(encodeId) {
    const my = myUid.split('@')[0];
    const f = await rpc('/r/SingleChatConversation/create', [{
      pairFirst: `${my}@cntaobao`, bizType: '11001',
      ctx: { createConversationCtx: JSON.stringify({ encryptUid: encodeId }), selfBizDomain: 'taobao' },
    }]);
    const conv = f.body?.singleChatConversation ?? f.body?.userConv?.singleChatConversation ?? {};
    const m = String(conv.extension?.accountRoleMap ?? '').match(/(\d+)\s*:\s*"?buyer"?/);
    if (!conv.cid || !m?.[1]) throw new Error('会话定位失败：响应缺少 cid 或买家 uid');
    return { cid: String(conv.cid), peer: m[1] };
  }

  async function listConversations(count = 50) {
    const f = await rpc('/r/Conversation/listNewestPagination', [9007199254740991, count]);
    const rows = Array.isArray(f.body?.userConvs) ? f.body.userConvs : [];
    return rows.map(r => parseQianniuConversation(r, myUid)).filter(Boolean);
  }

  async function listMessages(cid, count = 30) {
    const f = await rpc('/r/MessageManager/listUserMessages', [cid, false, Date.now() + 60_000, count, true]);
    const rows = Array.isArray(f.body?.userMessageModels) ? f.body.userMessageModels : [];
    return rows.map(parseQianniuImMessage).filter(Boolean).sort((a, b) => a.createdAt - b.createdAt);
  }

  async function sendText(cid, peer, text) {
    const f = await rpc('/r/MessageSend/sendByReceiverScope', [
      { uuid: randomUUID(), cid, conversationType: 1, content: { contentType: 1, text: { content: text, extension: {} } },
        redPointPolicy: 1, extension: {}, ctx: {}, mtags: {}, msgReadStatusSetting: 1 },
      { actualReceivers: [`${peer}@cntaobao`] },
    ]);
    const id = f.body?.messageId;
    if (!id) throw new Error('发送失败：响应里没有 messageId');
    return id;
  }

  return {
    get myUid() { return myUid; },
    get connected() { return !closed && ws?.readyState === 1; },
    connect, rpc, resolveConversation, listConversations, listMessages, sendText,
    onPush(fn) { pushListeners.add(fn); return () => pushListeners.delete(fn); },
    onDisconnect(fn) { disconnectListeners.add(fn); return () => disconnectListeners.delete(fn); },
    close() { closed = true; clearInterval(heartbeat); try { ws?.close?.(); } catch { /* ignore */ } ws = null; },
  };
}
