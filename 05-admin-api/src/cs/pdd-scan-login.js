import { randomUUID } from 'node:crypto';
import { ApiError, notFound } from '../http.js';
import { DEFAULT_USER_AGENT, generateAntiContent } from './pdd-anti-content.js';
import { parseCookieInput, upsertCsShop } from './cs-shop-store.js';
import { PDD_ORIGIN, verifyPddCookies } from './pdd-http.js';

const QRCODE_URL = `${PDD_ORIGIN}/janus/api/scan/login/qrcode`;
const SCAN_QUERY_URL = `${PDD_ORIGIN}/janus/api/scan/login/query`;
const LOGIN_REFERER = `${PDD_ORIGIN}/login/?redirectUrl=${PDD_ORIGIN}/`;
const SCAN_TTL_MS = 120_000;

class CookieJar {
  constructor() { this.store = new Map(); }
  setFromHeaders(headers) {
    const list = typeof headers?.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const item of list) {
      const [pair] = String(item).split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) this.store.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }
  cookieList() {
    return [...this.store.entries()].map(([name, value]) => ({ name, value, domain: '.pinduoduo.com', path: '/' }));
  }
  header() {
    return [...this.store.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

function buildFingerprint() {
  return {
    innerHeight: 752, innerWidth: 1179, devicePixelRatio: 1.5, availHeight: 1040, availWidth: 1920,
    height: 1080, width: 1920, colorDepth: 24, locationHref: LOGIN_REFERER,
    clientWidth: 1179, clientHeight: 752, offsetWidth: 1179, offsetHeight: 752,
    scrollWidth: 1179, scrollHeight: 752,
    navigator: {
      appCodeName: 'Mozilla', appName: 'Netscape', hardwareConcurrency: 8,
      language: 'zh-CN', cookieEnabled: true, platform: 'Win32', ua: DEFAULT_USER_AGENT,
    },
  };
}

export function createPddScanLoginManager({
  db, vault, verifiers = {}, fetchImpl = globalThis.fetch,
}) {
  const scans = new Map();
  const verifyPdd = verifiers.pdd ?? verifyPddCookies;

  async function postJson(scan, url, payload) {
    const anti = generateAntiContent(DEFAULT_USER_AGENT);
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        accept: 'application/json, text/plain, */*',
        'content-type': 'application/json;charset=UTF-8',
        origin: PDD_ORIGIN,
        referer: LOGIN_REFERER,
        'user-agent': DEFAULT_USER_AGENT,
        ...(scan.jar.header() ? { cookie: scan.jar.header() } : {}),
        ...(anti ? { 'anti-content': anti } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });
    scan.jar.setFromHeaders(res.headers);
    if (!res.ok) throw new Error(`拼多多扫码接口 HTTP ${res.status}`);
    return res.json();
  }

  async function startScan({ workspaceId, accountRole = 'cs', shopId = null }) {
    const scan = {
      id: randomUUID(),
      workspaceId,
      accountRole: accountRole === 'ops' ? 'ops' : 'cs',
      targetShopId: shopId || null,
      jar: new CookieJar(),
      fingerprint: buildFingerprint(),
      ticket: '',
      qrcodeUri: '',
      status: 'waiting',
      message: '请使用拼多多商家 App 扫码确认登录',
      shop: null,
      deadline: Date.now() + SCAN_TTL_MS,
    };
    const body = await postJson(scan, QRCODE_URL, { fingerprint: scan.fingerprint });
    const uri = body?.success === true ? String(body?.result?.uri ?? '') : '';
    if (!uri) throw new Error(String(body?.errorMsg || body?.error_msg || '获取拼多多登录二维码失败'));
    scan.qrcodeUri = uri;
    scan.ticket = uri.includes('data=') ? uri.split('data=')[1] : uri;
    scans.set(scan.id, scan);
    return {
      scanId: scan.id,
      qrcodeUri: scan.qrcodeUri,
      accountRole: scan.accountRole,
      status: scan.status,
      message: scan.message,
    };
  }

  async function pollScan(workspaceId, scanId) {
    const scan = scans.get(scanId);
    if (!scan || scan.workspaceId !== workspaceId) throw notFound('PDD scan session');
    if (['done', 'cancelled', 'failed', 'expired'].includes(scan.status)) {
      return { scanId: scan.id, status: scan.status, message: scan.message, shop: scan.shop };
    }
    if (Date.now() > scan.deadline) {
      scan.status = 'expired';
      scan.message = '二维码已过期，请重新获取';
      return { scanId: scan.id, status: scan.status, message: scan.message, shop: null };
    }
    try {
      const body = await postJson(scan, SCAN_QUERY_URL, { data: scan.ticket, fingerprint: scan.fingerprint });
      if (body?.success !== true) {
        return { scanId: scan.id, status: scan.status, message: scan.message, shop: null };
      }
      const code = Number(body?.result?.status ?? 1);
      if (code === 2) {
        scan.status = 'scanned';
        scan.message = '已扫码，请在拼多多商家 App 中点击确认登录';
      } else if (code === 3) {
        const cookies = scan.jar.cookieList();
        const vo = body?.result?.userInfoVO ?? {};
        let identity;
        if (cookies.length) {
          identity = await verifyPdd(cookies, { fallbackShopName: '' });
        } else if (vo.mallId) {
          identity = {
            platformShopId: String(vo.mallId),
            shopName: String(vo.username || `拼多多店铺 ${vo.mallId}`),
            accountName: String(vo.username || ''),
            platformUserId: String(vo.id || ''),
          };
        } else {
          throw new Error('扫码成功但未收到有效会话 Cookie');
        }
        const finalCookies = cookies.length ? parseCookieInput(cookies).cookieList : [{ name: 'PASS_ID', value: `scan_${vo.id || vo.mallId}` }];
        scan.shop = await upsertCsShop(db, vault, workspaceId, {
          shopId: scan.targetShopId,
          platform: 'pdd',
          platformShopId: identity.platformShopId,
          shopName: identity.shopName,
          shopLogo: identity.shopLogo ?? '',
          accountName: identity.accountName || String(vo.username ?? ''),
          platformUserId: identity.platformUserId || String(vo.id ?? ''),
          accountRole: scan.accountRole,
          cookies: finalCookies,
          status: 'logged_in',
        });
        scan.status = 'done';
        scan.message = `扫码登录成功：${scan.shop.shopName}`;
      }
    } catch (err) {
      scan.status = 'failed';
      scan.message = err instanceof Error ? err.message : '扫码状态查询失败';
    }
    return { scanId: scan.id, status: scan.status, message: scan.message, shop: scan.shop };
  }

  function cancelScan(workspaceId, scanId) {
    const scan = scans.get(scanId);
    if (!scan || scan.workspaceId !== workspaceId) throw notFound('PDD scan session');
    if (['waiting', 'scanned'].includes(scan.status)) {
      scan.status = 'cancelled';
      scan.message = '已取消扫码登录';
    }
    return { scanId: scan.id, status: scan.status, message: scan.message, shop: null };
  }

  return { startScan, pollScan, cancelScan };
}
