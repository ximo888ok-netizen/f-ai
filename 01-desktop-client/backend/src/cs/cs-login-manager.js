import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ApiError, notFound } from '../http.js';
import { launchCdpBrowser } from './cdp-browser.js';
import { CS_PLATFORMS, parseCookieInput, upsertCsShop } from './cs-shop-store.js';
import { DOUYIN_HOME_URL, DOUYIN_LOGIN_URL, DOUYIN_PROBE_SCRIPT, verifyDouyinCookies } from './douyin-verify.js';
import { PDD_HOME_URL, PDD_LOGIN_URL, verifyPddCookies } from './pdd-http.js';
import { QIANNIU_LOGIN_URL, QIANNIU_SWITCH_TO_PASSWORD_JS, verifyQianniuCookies } from './qianniu-verify.js';

const LOGIN_URLS = {
  pdd: PDD_LOGIN_URL,
  douyin: DOUYIN_LOGIN_URL,
  qianniu: QIANNIU_LOGIN_URL,
};

function pddAutofillScript(username, password) {
  return `(() => {
    const items = [...document.querySelectorAll('div,button,a,span')];
    const tab = items.find(el => (el.textContent || '').trim() === '账号登录');
    if (tab) tab.click();
    const setVal = (el, v) => {
      if (!el) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(el, v); else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const u = document.querySelector("input[type='text'], input[name='username']");
    const p = document.querySelector("input[type='password']");
    if (u && p) { setVal(u, ${JSON.stringify(username)}); setVal(p, ${JSON.stringify(password)}); }
  })()`;
}

function pddSmsSubmitScript(smsCode) {
  return `(() => {
    const codeInput = document.querySelector("input[placeholder*='验证码'], input[placeholder*='短信'], input[aria-label*='验证码']");
    if (!codeInput) return { ok: false, error: '未找到短信验证码输入框，请在浏览器窗口查看' };
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(codeInput, ${JSON.stringify(smsCode)});
    else codeInput.value = ${JSON.stringify(smsCode)};
    codeInput.dispatchEvent(new Event('input', { bubbles: true }));
    codeInput.dispatchEvent(new Event('change', { bubbles: true }));
    const btn = [...document.querySelectorAll('button')].find(b => /登录|确认|验证/.test(b.textContent || ''));
    if (btn) btn.click();
    return { ok: true };
  })()`;
}

function publicSessionView(session) {
  return {
    sessionId: session.id,
    platform: session.platform,
    accountRole: session.accountRole || 'cs',
    status: session.status,
    state: session.status,
    message: session.message,
    shop: session.shop,
  };
}

function checkCookiesReady(platform, cookiesMap, targetUrl) {
  const url = String(targetUrl || '');
  if (platform === 'pdd') return Boolean(cookiesMap.PASS_ID && cookiesMap.JSESSIONID && !url.includes('/login'));
  if (platform === 'douyin') return Boolean(cookiesMap.sessionid && !url.includes('/login'));
  if (platform === 'qianniu') return Boolean(cookiesMap.unb && cookiesMap.cookie2 && cookiesMap.sgcookie);
  return false;
}

export function createCsLoginManager({
  db,
  vault,
  stateDir = null,
  launchBrowser = launchCdpBrowser,
  verifiers = {},
  pollMs = 1000,
  timeoutMs = 300_000,
}) {
  const sessions = new Map();
  const resolveVerifiers = () => ({
    pdd: verifiers.pdd ?? verifyPddCookies,
    douyin: verifiers.douyin ?? verifyDouyinCookies,
    qianniu: verifiers.qianniu ?? verifyQianniuCookies,
  });

  async function finalizeSession(session) {
    session.status = 'verifying';
    session.message = '已检测到登录态，正在核验店铺身份…';
    const rawCookies = await session.browser.getCookies();
    const parsed = parseCookieInput(rawCookies);
    const activeVerifiers = resolveVerifiers();
    let identity;

    if (session.platform === 'pdd') {
      const target = await session.browser.getTarget();
      if (!String(target?.url || '').includes('/home')) {
        await session.browser.navigate(PDD_HOME_URL).catch(() => {});
        await sleep(Math.min(500, pollMs));
      }
      const latestCookies = await session.browser.getCookies().catch(() => rawCookies);
      identity = await activeVerifiers.pdd(latestCookies);
    } else if (session.platform === 'douyin') {
      const target = await session.browser.getTarget();
      if (!String(target?.url || '').includes('fxg.jinritemai.com/ffa/')) {
        await session.browser.navigate(DOUYIN_HOME_URL).catch(() => {});
        await sleep(Math.min(700, pollMs));
      }
      const probeIdentity = await session.browser.evaluate(DOUYIN_PROBE_SCRIPT).catch(() => null);
      identity = await activeVerifiers.douyin(parsed.cookieList, { probeIdentity });
    } else {
      identity = await activeVerifiers.qianniu(parsed.cookieList);
    }

    const latestList = await session.browser.getCookies().catch(() => parsed.cookieList);
    const shop = await upsertCsShop(db, vault, session.workspaceId, {
      shopId: session.targetShopId,
      platform: session.platform,
      platformShopId: identity.platformShopId,
      shopName: identity.shopName,
      shopLogo: identity.shopLogo ?? '',
      accountName: identity.accountName,
      platformUserId: identity.platformUserId,
      accountRole: session.accountRole || 'cs',
      cookies: latestList,
      password: session.password,
      status: 'logged_in',
    });
    session.shop = shop;
    session.status = 'done';
    session.message = `已绑定店铺：${shop.shopName || shop.platformShopId}`;
  }

  async function closeBrowser(session) {
    if (session.timer) { clearInterval(session.timer); session.timer = null; }
    const browser = session.browser;
    session.browser = null;
    if (browser) await browser.close().catch(() => {});
  }

  async function tick(session) {
    if (session.busy || session.status !== 'waiting' || !session.browser) return;
    session.busy = true;
    try {
      if (Date.now() > session.deadline) {
        session.status = 'timeout';
        session.message = '登录超时，请重新发起登录';
        await closeBrowser(session);
        return;
      }
      if (!(await session.browser.isAlive())) {
        session.status = 'cancelled';
        session.message = '登录窗口已关闭';
        await closeBrowser(session);
        return;
      }
      const target = await session.browser.getTarget();
      if (session.platform === 'qianniu' && session.ticks < 10) {
        await session.browser.evaluate(QIANNIU_SWITCH_TO_PASSWORD_JS).catch(() => {});
      }
      session.ticks += 1;
      const cookies = await session.browser.getCookies().catch(() => []);
      if (!cookies.length) return;
      const { cookiesMap } = parseCookieInput(cookies);
      if (!checkCookiesReady(session.platform, cookiesMap, target?.url)) return;

      await finalizeSession(session);
      await closeBrowser(session);
    } catch (err) {
      session.status = 'failed';
      session.message = err instanceof Error ? err.message : String(err);
      await closeBrowser(session);
    } finally {
      session.busy = false;
    }
  }

  async function startLogin({ workspaceId, platform, shopId = null, accountRole = 'cs', username = '', password = '' }) {
    if (!CS_PLATFORMS.includes(platform)) throw new ApiError(400, 'INVALID_PLATFORM', '不支持的客服平台');
    const id = randomUUID();
    const profileKey = String(shopId || id).replace(/[^a-zA-Z0-9_-]/g, '_');
    const profileDir = join(stateDir || join(tmpdir(), 'fai-cs-state'), 'cs-login-profiles', platform, profileKey);
    const session = {
      id, workspaceId, platform, targetShopId: shopId || null,
      accountRole: accountRole === 'ops' ? 'ops' : 'cs',
      password: password || '',
      status: 'starting', message: '正在启动本地浏览器登录窗口…',
      shop: null, browser: null, timer: null, busy: false, ticks: 0,
      deadline: Date.now() + timeoutMs,
    };
    sessions.set(id, session);
    try {
      session.browser = await launchBrowser({ profileDir, startUrl: 'about:blank' });
      await session.browser.clearCookies().catch(() => {});
      await session.browser.navigate(LOGIN_URLS[platform]);
      if (platform === 'pdd' && username && password) {
        await sleep(Math.min(400, pollMs));
        await session.browser.evaluate(pddAutofillScript(username, password)).catch(() => {});
      }
      session.status = 'waiting';
      session.message = '请在弹出的浏览器窗口中完成登录';
      session.timer = setInterval(() => { void tick(session); }, pollMs);
      session.timer.unref?.();
      return publicSessionView(session);
    } catch (err) {
      session.status = 'failed';
      session.message = err instanceof Error ? err.message : String(err);
      await closeBrowser(session);
      throw err;
    }
  }

  function requireSession(workspaceId, sessionId) {
    const session = sessions.get(sessionId);
    if (!session || session.workspaceId !== workspaceId) throw notFound('Login session');
    return session;
  }

  return {
    startLogin,
    async getSession(workspaceId, sessionId) {
      const session = requireSession(workspaceId, sessionId);
      if (session.status === 'waiting') await tick(session);
      return publicSessionView(session);
    },
    async cancelLogin(workspaceId, sessionId) {
      const session = requireSession(workspaceId, sessionId);
      if (['waiting', 'starting'].includes(session.status)) {
        session.status = 'cancelled';
        session.message = '已取消登录';
      }
      await closeBrowser(session);
      return publicSessionView(session);
    },
    async submitSmsCode(workspaceId, sessionId, smsCode) {
      const session = requireSession(workspaceId, sessionId);
      if (!session.browser || session.status !== 'waiting') {
        throw new ApiError(409, 'INVALID_LOGIN_STATE', '当前登录会话不在等待输入验证码状态');
      }
      const res = await session.browser.evaluate(pddSmsSubmitScript(String(smsCode || '').trim()));
      if (res && res.ok === false) throw new ApiError(400, 'SMS_INPUT_NOT_FOUND', res.error || '无法填入短信验证码');
      session.message = '已提交短信验证码，正在等待登录完成…';
      return publicSessionView(session);
    },
    async closeAll() {
      await Promise.all([...sessions.values()].map(closeBrowser));
    },
  };
}
