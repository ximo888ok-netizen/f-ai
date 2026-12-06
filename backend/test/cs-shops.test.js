import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { generateAntiContent } from '../src/cs/pdd-anti-content.js';
import { parseCookieInput, readCsShopCredentials } from '../src/cs/cs-shop-store.js';
import { verifyPddCookies } from '../src/cs/pdd-http.js';
import { verifyDouyinCookies } from '../src/cs/douyin-verify.js';
import { verifyQianniuCookies } from '../src/cs/qianniu-verify.js';
import { createModelVault } from '../src/runtime-models.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

function fakeCdpBrowserFactory(scenarios) {
  const launches = [];
  const launchBrowser = async ({ startUrl }) => {
    const scenario = scenarios.shift();
    let url = startUrl;
    let cookies = [];
    let closed = false;
    let pollStep = 0;
    const state = { cleared: false, navigated: [], evaluated: [], closed: false };
    launches.push(state);
    return {
      async clearCookies() { state.cleared = true; },
      async navigate(nextUrl) {
        url = nextUrl;
        state.navigated.push(nextUrl);
      },
      async evaluate(expr) {
        state.evaluated.push(expr);
        return scenario.onEvaluate ? scenario.onEvaluate(expr) : null;
      },
      async getTarget() {
        pollStep += 1;
        if (scenario.readyAtStep && pollStep >= scenario.readyAtStep) {
          url = scenario.readyUrl ?? url;
          cookies = scenario.readyCookies ?? cookies;
        }
        return { type: 'page', url, webSocketDebuggerUrl: 'ws://127.0.0.1:0/page' };
      },
      async getCookies() { return cookies; },
      async isAlive() { return !closed; },
      async close() { closed = true; state.closed = true; },
    };
  };
  return { launchBrowser, launches };
}

test('Anti-Content generation, cookie parsing and 3-platform HTTP verifiers', async () => {
  const token = generateAntiContent();
  assert.equal(typeof token, 'string');
  assert.ok(token.length > 50);

  const fromHeader = parseCookieInput('foo=1; PASS_ID=secret_pass; JSESSIONID=js_1');
  assert.equal(fromHeader.cookiesMap.PASS_ID, 'secret_pass');
  assert.equal(fromHeader.count, 3);

  const fromArray = parseCookieInput([
    { name: 'unb', value: 'host-unb', domain: 'myseller.taobao.com', path: '/' },
    { name: 'unb', value: 'shared-unb', domain: '.taobao.com', path: '/' },
  ]);
  assert.equal(fromArray.cookiesMap.unb, 'shared-unb');
  assert.throws(() => parseCookieInput('   '), /不能为空/);

  const pddIdentity = await verifyPddCookies({ PASS_ID: 'p1', JSESSIONID: 'j1' }, {
    fetchImpl: async url => {
      if (url.includes('userinfo')) {
        return new Response(JSON.stringify({ success: true, result: { id: 901, username: 'pdd_owner', mall_id: 7001 } }));
      }
      return new Response(JSON.stringify({ success: true, result: { mallId: '7001', mallName: '拼多多茶具旗舰店', mallLogo: 'https://img.test/logo.png' } }));
    },
  });
  assert.equal(pddIdentity.platformShopId, '7001');
  assert.equal(pddIdentity.shopName, '拼多多茶具旗舰店');

  const dyHtml = `<script>window.__SSR_CONFIG_ECOM_FXG_ADMIN = ${JSON.stringify({
    initialData: { 'fxg-admin': { userData: { user: { id: 8822, shop_name: '抖店瓷器专营', shop_type: 1, token: 'tok' } } } },
  })}</script>`;
  const dyIdentity = await verifyDouyinCookies({ sessionid: 'dy_sess_1' }, {
    fetchImpl: async () => new Response(dyHtml, { status: 200 }),
  });
  assert.equal(dyIdentity.platformShopId, '8822');
  assert.equal(dyIdentity.shopName, '抖店瓷器专营');

  const qnIdentity = await verifyQianniuCookies({ unb: '334455', cookie2: 'c2', sgcookie: 'sg', lgc: '%E5%8D%83%E7%89%9B%E8%8C%B6%E8%88%8D' }, {
    fetchImpl: async () => new Response(JSON.stringify({ page: { totalNumber: 0, totalPage: 0 }, mainOrders: [] }), { status: 200 }),
  });
  assert.equal(qnIdentity.platformShopId, '334455');
  assert.equal(qnIdentity.shopName, '千牛茶舍');
});

test('CS shops routes: encrypted storage, cross-shop protection, tenant isolation & CDP login lifecycle', async t => {
  const db = new PGlite();
  await migrate(db);
  const vault = await createModelVault({ secretHex: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' });
  const browserMock = fakeCdpBrowserFactory([
    {
      readyAtStep: 2,
      readyUrl: 'https://mms.pinduoduo.com/home/',
      readyCookies: [{ name: 'PASS_ID', value: 'pdd_cdp_secret', domain: '.pinduoduo.com', path: '/' }, { name: 'JSESSIONID', value: 'j99', domain: '.pinduoduo.com', path: '/' }],
    },
    {
      readyAtStep: 2,
      readyUrl: 'https://fxg.jinritemai.com/ffa/mshop/homepage/index',
      readyCookies: [{ name: 'sessionid', value: 'dy_cdp_secret', domain: '.jinritemai.com', path: '/' }],
      onEvaluate: () => ({ accountId: 'dy-9988', shopName: '抖店CDP测试店', shopType: 1 }),
    },
    {
      readyAtStep: 2,
      readyCookies: [
        { name: 'unb', value: 'qn-7766', domain: '.taobao.com', path: '/' },
        { name: 'cookie2', value: 'ck2', domain: '.taobao.com', path: '/' },
        { name: 'sgcookie', value: 'sg1', domain: '.taobao.com', path: '/' },
        { name: 'lgc', value: '千牛CDP店铺', domain: '.taobao.com', path: '/' },
      ],
    },
    { readyAtStep: 99 },
  ]);

  let verifyAlive = true;
  const verifiers = {
    pdd: async parsed => {
      if (!verifyAlive) throw new Error('PASS_ID 已失效');
      const hasCdp = Array.isArray(parsed) && parsed.some(c => c.value === 'pdd_cdp_secret');
      return hasCdp
        ? { platformShopId: 'pdd-cdp-1', shopName: 'PDD扫码店', shopLogo: '', accountName: 'boss', platformUserId: '101' }
        : { platformShopId: 'pdd-cookie-1', shopName: 'PDD导入店', shopLogo: '', accountName: 'ops', platformUserId: '102' };
    },
    douyin: async (_cookies, opts) => {
      if (opts?.probeIdentity?.accountId) {
        return { platformShopId: opts.probeIdentity.accountId, shopName: opts.probeIdentity.shopName, accountName: opts.probeIdentity.shopName, platformUserId: opts.probeIdentity.accountId };
      }
      return { platformShopId: 'dy-cookie-1', shopName: '抖店导入店', accountName: 'dy-op', platformUserId: 'dy-cookie-1' };
    },
    qianniu: async cookies => {
      const unb = cookies.find(c => c.name === 'unb')?.value ?? 'qn-unknown';
      const lgc = cookies.find(c => c.name === 'lgc')?.value ?? unb;
      return { platformShopId: unb, shopName: lgc, accountName: lgc, platformUserId: unb };
    },
  };

  const app = await buildAuthTestApp({
    db,
    csLoginOptions: { vault, launchBrowser: browserMock.launchBrowser, verifiers, pollMs: 50, timeoutMs: 5000 },
  });
  t.after(async () => { await app.close(); await db.close(); });

  async function api(status, method, url, account, payload) {
    const headers = account ? { authorization: 'Bearer ' + account.token, 'x-workspace-id': account.workspaces[0].id } : {};
    const res = await app.inject({ method, url, headers, payload });
    assert.equal(res.statusCode, status, res.body);
    return res.json();
  }

  const reg = email => api(201, 'POST', '/v1/auth/register', null, null);
  const wsA = await api(201, 'POST', '/v1/auth/register', null, await registrationPayload(app, {
    email: randomUUID() + '@a.test', password: 'pw-a-123456', type: 'enterprise', workspaceName: 'A店群', displayName: 'A老板',
  }));
  const wsB = await api(201, 'POST', '/v1/auth/register', null, await registrationPayload(app, {
    email: randomUUID() + '@b.test', password: 'pw-b-123456', type: 'enterprise', workspaceName: 'B店群', displayName: 'B老板',
  }));
  void reg;

  // 1. Cookie import + encryption assertion
  const imported = await api(201, 'POST', '/v1/cs/shops/import-cookie', wsA, {
    platform: 'pdd',
    cookieText: 'PASS_ID=pdd_plaintext_secret; JSESSIONID=js_plain',
  });
  assert.equal(imported.shop.platformShopId, 'pdd-cookie-1');
  assert.equal(imported.shop.status, 'logged_in');
  assert.ok(!('cookieCipher' in imported.shop));

  const rawDb = (await db.query('SELECT cookie_cipher FROM cs_shops WHERE id = $1', [imported.shop.id])).rows[0];
  assert.ok(rawDb.cookie_cipher);
  assert.ok(!rawDb.cookie_cipher.includes('pdd_plaintext_secret'));
  const creds = await readCsShopCredentials(db, vault, wsA.workspaces[0].id, imported.shop.id);
  assert.equal(creds.cookiesMap.PASS_ID, 'pdd_plaintext_secret');

  // 2. Cross-shop relogin protection
  await api(409, 'POST', '/v1/cs/shops/import-cookie', wsA, {
    platform: 'qianniu',
    shopId: imported.shop.id,
    cookieText: 'unb=qn-1; cookie2=c2; sgcookie=s1',
  });

  // 3. CDP login for PDD (with autofill + password seal), Douyin & Qianniu
  const pddStart = await api(202, 'POST', '/v1/cs/shops/login/start', wsA, {
    platform: 'pdd', username: 'pdd_boss', password: 'super_secret_password',
  });
  let pddPoll = pddStart;
  for (let i = 0; i < 10 && pddPoll.status !== 'done'; i += 1) {
    pddPoll = await api(200, 'GET', '/v1/cs/shops/login/' + pddStart.sessionId, wsA);
  }
  assert.equal(pddPoll.status, 'done');
  assert.equal(pddPoll.shop.platformShopId, 'pdd-cdp-1');
  assert.equal(pddPoll.shop.hasPassword, true);
  assert.equal(browserMock.launches[0].cleared, true);
  assert.equal(browserMock.launches[0].closed, true);
  const pddCreds = await readCsShopCredentials(db, vault, wsA.workspaces[0].id, pddPoll.shop.id);
  assert.equal(pddCreds.password, 'super_secret_password');
  assert.equal(pddCreds.cookiesMap.PASS_ID, 'pdd_cdp_secret');

  const dyStart = await api(202, 'POST', '/v1/cs/shops/login/start', wsA, { platform: 'douyin' });
  let dyPoll = dyStart;
  for (let i = 0; i < 10 && dyPoll.status !== 'done'; i += 1) {
    dyPoll = await api(200, 'GET', '/v1/cs/shops/login/' + dyStart.sessionId, wsA);
  }
  assert.equal(dyPoll.status, 'done');
  assert.equal(dyPoll.shop.platformShopId, 'dy-9988');

  const qnStart = await api(202, 'POST', '/v1/cs/shops/login/start', wsA, { platform: 'qianniu' });
  let qnPoll = qnStart;
  for (let i = 0; i < 10 && qnPoll.status !== 'done'; i += 1) {
    qnPoll = await api(200, 'GET', '/v1/cs/shops/login/' + qnStart.sessionId, wsA);
  }
  assert.equal(qnPoll.status, 'done');
  assert.equal(qnPoll.shop.platformShopId, 'qn-7766');

  // 4. Cancel login closes browser
  const cancelStart = await api(202, 'POST', '/v1/cs/shops/login/start', wsA, { platform: 'pdd' });
  await api(404, 'GET', '/v1/cs/shops/login/' + cancelStart.sessionId, wsB);
  const cancelled = await api(200, 'POST', '/v1/cs/shops/login/' + cancelStart.sessionId + '/cancel', wsA);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(browserMock.launches[3].closed, true);

  // 5. Verify + Patch + Isolation + Delete
  const listedA = await api(200, 'GET', '/v1/cs/shops', wsA);
  assert.equal(listedA.items.length, 4);
  assert.deepEqual((await api(200, 'GET', '/v1/cs/shops', wsB)).items, []);

  verifyAlive = false;
  const verifyFail = await api(200, 'POST', `/v1/cs/shops/${pddPoll.shop.id}/verify`, wsA);
  assert.equal(verifyFail.ok, false);
  assert.equal(verifyFail.shop.status, 'expired');
  assert.match(verifyFail.error, /PASS_ID/);

  const patched = await api(200, 'PATCH', `/v1/cs/shops/${pddPoll.shop.id}`, wsA, {
    aiEnabled: true, settings: { replyGapSec: 2 },
  });
  assert.equal(patched.aiEnabled, true);
  assert.equal(patched.settings.replyGapSec, 2);

  await api(404, 'POST', `/v1/cs/shops/${pddPoll.shop.id}/verify`, wsB);
  await api(404, 'PATCH', `/v1/cs/shops/${pddPoll.shop.id}`, wsB, { aiEnabled: false });
  await api(404, 'DELETE', `/v1/cs/shops/${pddPoll.shop.id}`, wsB);

  const deleted = await api(200, 'DELETE', `/v1/cs/shops/${imported.shop.id}`, wsA);
  assert.equal(deleted.deleted, true);
  assert.equal((await api(200, 'GET', '/v1/cs/shops?platform=pdd', wsA)).items.length, 1);
});
