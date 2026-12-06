import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_USER_AGENT, generateAntiContent } from './pdd-anti-content.js';
import { parseCookieInput } from './cs-shop-store.js';

export const PDD_ORIGIN = 'https://mms.pinduoduo.com';
export const PDD_HOST = 'mms.pinduoduo.com';
export const PDD_LOGIN_URL = `${PDD_ORIGIN}/login`;
export const PDD_HOME_URL = `${PDD_ORIGIN}/home/`;
const USER_INFO_URL = `${PDD_ORIGIN}/janus/api/new/userinfo`;
const SHOP_INFO_URL = `${PDD_ORIGIN}/earth/api/merchant/queryMerchantInfoByMallId`;
const SESSION_EXPIRED_CODE = 43001;

const throttleNextAt = new Map();

export function resetPddThrottle() {
  throttleNextAt.clear();
}

function normalizeCookiesMap(cookies) {
  if (!cookies) return {};
  if (typeof cookies === 'string' || Array.isArray(cookies)) return parseCookieInput(cookies).cookiesMap;
  return { ...cookies };
}

/**
 * Throttled, retry-aware HTTP client for PDD MMS APIs with 43001 session relogin replay.
 */
export class PddHttpClient {
  constructor(opts = {}) {
    this.shopId = opts.shopId ?? '';
    this.userId = opts.userId ?? '';
    this.cookies = normalizeCookiesMap(opts.cookies);
    this.userAgent = opts.userAgent ?? DEFAULT_USER_AGENT;
    this.injectAntiContent = opts.injectAntiContent === true;
    this.onSessionExpired = opts.onSessionExpired ?? null;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.maxRetries = opts.maxRetries ?? 3;
    this.retryDelay = opts.retryDelay ?? 1000;
    this.backoff = opts.backoff ?? 2;
    this.defaultMinInterval = opts.defaultMinInterval ?? 500;
    this.domainIntervals = { [PDD_HOST]: 800, ...(opts.domainIntervals ?? {}) };
  }

  setCookies(cookies) {
    this.cookies = normalizeCookiesMap(cookies);
  }

  setSessionExpiredHandler(fn) {
    this.onSessionExpired = fn;
  }

  cookieHeader() {
    return Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async throttle(url, signal) {
    const host = new URL(url).hostname;
    const minGap = this.domainIntervals[host] ?? this.defaultMinInterval;
    if (minGap <= 0) return;
    const key = `${this.shopId || 'anon'}|${host}`;
    const now = Date.now();
    const waitUntil = Math.max(now, throttleNextAt.get(key) ?? 0);
    throttleNextAt.set(key, waitUntil + minGap);
    if (waitUntil > now) await sleep(waitUntil - now, undefined, { signal });
  }

  async request(method, url, opts = {}) {
    const useAnti = opts.injectAntiContent ?? this.injectAntiContent;
    const noReplay = opts.noReplay === true;
    const maxAttempts = opts.noRetry || noReplay ? 1 : this.maxRetries;
    let reloginUsed = false;

    for (let attempt = 1; ; attempt += 1) {
      opts.signal?.throwIfAborted();
      await this.throttle(url, opts.signal);
      const headers = {
        'accept': 'application/json, text/plain, */*',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'content-type': 'application/json',
        'user-agent': this.userAgent,
        ...(Object.keys(this.cookies).length ? { cookie: this.cookieHeader() } : {}),
        ...(useAnti ? { 'anti-content': generateAntiContent(this.userAgent) } : {}),
        ...(opts.headers ?? {}),
      };
      try {
        const res = await this.fetchImpl(url, {
          method,
          headers,
          body: opts.body !== undefined && method !== 'GET' ? JSON.stringify(opts.body) : undefined,
          signal: opts.signal ?? AbortSignal.timeout(30000),
        });
        if (res.status >= 500 && attempt < maxAttempts) {
          throw new Error(`HTTP ${res.status}`);
        }
        const rawText = await res.text();
        let data = null;
        try { data = JSON.parse(rawText); } catch { data = { rawText }; }
        const code = Number(data?.error_code ?? data?.errorCode ?? 0);
        const msg = String(data?.error_msg ?? data?.errorMsg ?? '');
        if (!noReplay && !reloginUsed && this.onSessionExpired && code === SESSION_EXPIRED_CODE && /过期|expire/i.test(msg)) {
          reloginUsed = true;
          if (await this.onSessionExpired()) {
            attempt = Math.max(attempt - 1, 0);
            continue;
          }
        }
        return data;
      } catch (err) {
        if (opts.signal?.aborted || attempt >= maxAttempts) throw err;
        const jitter = 1 + 0.1 + Math.random() * 0.2;
        await sleep(Math.round(this.retryDelay * (this.backoff ** (attempt - 1)) * jitter), undefined, { signal: opts.signal });
      }
    }
  }
}

export async function verifyPddCookies(cookieInput, { fetchImpl } = {}) {
  const parsed = parseCookieInput(cookieInput);
  const client = new PddHttpClient({ cookies: parsed.cookiesMap, fetchImpl, maxRetries: 1, domainIntervals: { [PDD_HOST]: 0 } });
  const userBody = await client.request('POST', USER_INFO_URL, { body: {}, injectAntiContent: true });
  const userResult = userBody?.success === true ? (userBody.result ?? {}) : null;

  const shopBody = await client.request('POST', SHOP_INFO_URL, { body: {}, injectAntiContent: false });
  if (shopBody?.success !== true || !shopBody.result) {
    const detail = String(shopBody?.error_msg ?? shopBody?.errorMsg ?? '拼多多会话无效或已过期');
    throw new Error(`拼多多会话校验失败：${detail}`);
  }
  const shop = shopBody.result;
  const platformShopId = String(shop.mallId ?? userResult?.mall_id ?? '').trim();
  if (!platformShopId) throw new Error('拼多多接口未返回店铺 ID（mallId）');

  return {
    platformShopId,
    shopName: String(shop.mallName ?? '').trim() || `拼多多店铺 ${platformShopId}`,
    shopLogo: String(shop.mallLogo ?? '').trim(),
    platformUserId: String(userResult?.id ?? '').trim(),
    accountName: String(userResult?.username ?? '').trim(),
  };
}
