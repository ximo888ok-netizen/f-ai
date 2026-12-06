import { DEFAULT_USER_AGENT } from './pdd-anti-content.js';
import { parseCookieInput } from './cs-shop-store.js';

export const DOUYIN_LOGIN_URL = 'https://fxg.jinritemai.com/login/common';
export const DOUYIN_HOME_URL = 'https://fxg.jinritemai.com/ffa/mshop/homepage/index?channel=zhaoshang';

export const DOUYIN_PROBE_SCRIPT = `(() => {
  const cfg = window["__SSR_CONFIG_ECOM_FXG_ADMIN"];
  const user = cfg && cfg.initialData && cfg.initialData["fxg-admin"] && cfg.initialData["fxg-admin"].userData && cfg.initialData["fxg-admin"].userData.user;
  return user ? {
    accountId: user.id ? String(user.id) : "",
    shopName: user.shop_name || "",
    shopType: typeof user.shop_type === "number" ? user.shop_type : null,
    token: user.token || ""
  } : null;
})()`;

export function extractDouyinSsrIdentity(html) {
  if (typeof html !== 'string' || !html) return null;
  const marker = '__SSR_CONFIG_ECOM_FXG_ADMIN';
  const idx = html.indexOf(marker);
  if (idx === -1) return null;
  const start = html.indexOf('{', idx);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\' && inString) { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(html.slice(start, i + 1));
          const user = parsed?.initialData?.['fxg-admin']?.userData?.user;
          if (!user?.id) return null;
          return {
            accountId: String(user.id),
            shopName: String(user.shop_name ?? '').trim(),
            shopType: typeof user.shop_type === 'number' ? user.shop_type : null,
            token: String(user.token ?? ''),
          };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export async function verifyDouyinCookies(cookieInput, { fetchImpl = globalThis.fetch, probeIdentity = null } = {}) {
  const parsed = parseCookieInput(cookieInput);
  if (!parsed.cookiesMap.sessionid) {
    throw new Error('抖店 Cookie 缺少 sessionid，请重新登录或粘贴完整 Cookie');
  }
  let identity = probeIdentity;
  if (!identity?.accountId) {
    const res = await fetchImpl(DOUYIN_HOME_URL, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'cookie': parsed.cookieHeader,
        'user-agent': DEFAULT_USER_AGENT,
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(20000),
    });
    if (res.url?.includes('/login') || res.status >= 400) {
      throw new Error(`抖店会话无效或已跳回登录页（HTTP ${res.status}）`);
    }
    const html = await res.text();
    identity = extractDouyinSsrIdentity(html);
  }
  if (!identity?.accountId) {
    throw new Error('抖店首页未返回有效的店铺身份（__SSR_CONFIG_ECOM_FXG_ADMIN），Cookie 可能已失效');
  }
  const shopName = identity.shopName || `抖店店铺 ${identity.accountId}`;
  return {
    platformShopId: String(identity.accountId),
    platformUserId: String(identity.accountId),
    shopName,
    accountName: shopName,
    shopLogo: '',
  };
}
