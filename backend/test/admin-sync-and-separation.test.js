import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { parse } from 'yaml';
import { buildSeparatedBundle } from '../ops/build-separated.mjs';
import { adminApiPath } from '../../前端设计审查/studio-api-routes.js';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { createModelVault } from '../src/runtime-models.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const browser = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 150000 };

test('platform commerce telemetry aggregates shared + dedicated DBs with strict operator auth and zero secret leakage', async t => {
  const db = new PGlite();
  const dedicated = new PGlite();
  await Promise.all([migrate(db), migrate(dedicated)]);
  const dedicatedDatabases = new Map([['ded-1', dedicated]]);
  const vault = await createModelVault({ secretHex: '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff' });
  const platformOperatorIds = new Set();
  const app = await buildAuthTestApp({
    db, dedicatedDatabases, providers: createProviders(), platformOperatorIds,
    csLoginOptions: {
      vault,
      verifiers: {
        pdd: async (_c, { fallbackShopName }) => ({ platformShopId: 'plat-p1', shopName: fallbackShopName || '拼多多共享店', accountName: 'op_pdd' }),
        douyin: async (_c, { fallbackShopName }) => ({ platformShopId: 'plat-d1', shopName: fallbackShopName || '抖店独立店', accountName: 'op_dy' }),
      },
    },
  });
  t.after(async () => { await app.close(); await db.close(); await dedicated.close(); });

  const regOp = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, {
    email: randomUUID() + '@example.test', password: 'operator-password-1', type: 'personal', displayName: '平台操作员',
  }) });
  const op = regOp.json();
  platformOperatorIds.add(op.account.id);

  const regCust = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, {
    email: randomUUID() + '@example.test', password: 'customer-password-1', type: 'enterprise', workspaceName: '分离测试商户', displayName: '店主',
  }) });
  const cust = regCust.json();
  const wsId = cust.workspaces[0].id;
  const custHdr = { authorization: 'Bearer ' + cust.token, 'x-workspace-id': wsId };

  await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers: custHdr, payload: { platform: 'pdd', accountRole: 'cs', shopName: '拼多多共享店', cookieText: 'PASS_ID=secret_cookie_value' } });
  await cutoverWorkspace(db, dedicated, wsId, 'ded-1');
  await app.inject({ method: 'POST', url: '/v1/cs/shops/import-cookie', headers: custHdr, payload: { platform: 'douyin', shopName: '抖店独立店', cookieText: 'sessionid=secret_dy' } });

  const unauth = await app.inject({ method: 'GET', url: '/v1/platform/commerce-summary' });
  assert.equal(unauth.statusCode, 401);
  const nonOp = await app.inject({ method: 'GET', url: '/v1/platform/commerce-summary', headers: { authorization: 'Bearer ' + cust.token } });
  assert.equal(nonOp.statusCode, 403);

  const summaryRes = await app.inject({ method: 'GET', url: '/v1/platform/commerce-summary', headers: { authorization: 'Bearer ' + op.token } });
  assert.equal(summaryRes.statusCode, 200);
  const summary = summaryRes.json();
  assert.equal(summary.shopsTotal, 2);
  assert.equal(summary.shopsByPlatform.pdd, 1);
  assert.equal(summary.shopsByPlatform.douyin, 1);

  const detailRes = await app.inject({ method: 'GET', url: `/v1/platform/customers/${wsId}/commerce`, headers: { authorization: 'Bearer ' + op.token } });
  assert.equal(detailRes.statusCode, 200);
  const raw = detailRes.body;
  assert.ok(!raw.includes('secret_cookie_value'));
  assert.ok(!raw.includes('secret_dy'));
  assert.equal(detailRes.json().shops.length, 2);
});

test('separated user-api and admin-api enforce strict route boundaries and share Bearer auth across origins', async t => {
  const db = new PGlite();
  await migrate(db);
  const vault = await createModelVault({ secretHex: '223344556677889900aabbccddeeff11223344556677889900aabbccddeeff11' });
  const adminApp = await buildAuthTestApp({
    db, providers: createProviders(), serviceRole: 'admin-api', serveStudio: 'none', origins: ['http://web-user.local'],
  });
  const userApp = await buildAuthTestApp({
    db, providers: createProviders(), serviceRole: 'user-api', serveStudio: 'none', origins: ['http://web-user.local'],
    csLoginOptions: {
      vault,
      verifiers: { pdd: async (_c, { fallbackShopName }) => ({ platformShopId: 'split-pdd-1', shopName: fallbackShopName || '跨域测试店', accountName: 'split_acc' }) },
    },
  });
  t.after(async () => { await adminApp.close(); await userApp.close(); await db.close(); });

  assert.equal((await adminApp.inject({ method: 'GET', url: '/' })).statusCode, 404);
  assert.equal((await adminApp.inject({ method: 'GET', url: '/v1/ops/deck?platform=pdd' })).statusCode, 404);
  assert.equal((await userApp.inject({ method: 'GET', url: '/merchant' })).statusCode, 404);
  assert.equal((await userApp.inject({ method: 'GET', url: '/v1/platform/overview' })).statusCode, 404);
  assert.equal((await userApp.inject({ method: 'GET', url: '/v1/admin/workspace/overview' })).statusCode, 404);

  // Check every declared HTTP method so mixed namespaces and shared operations
  // are resolved against the same route policy shipped to both clients and Nginx.
  const adminPaths = adminApp.swagger().paths, userPaths = userApp.swagger().paths;
  for (const path of new Set([...Object.keys(adminPaths), ...Object.keys(userPaths)])) {
    if (!path.startsWith('/v1/')) continue;
    const destination = adminApiPath.test(path) ? adminPaths : userPaths;
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
      if (adminPaths[path]?.[method] || userPaths[path]?.[method]) {
        assert.ok(destination[path]?.[method], method.toUpperCase() + ' routed to the wrong service: ' + path);
      }
    }
  }

  const reg = await adminApp.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(adminApp, {
    email: randomUUID() + '@example.test', password: 'split-origin-password', type: 'enterprise', workspaceName: '跨源工作区', displayName: '跨源店主',
  }) });
  assert.equal(reg.statusCode, 201);
  const s = reg.json();
  const wsId = s.workspaces[0].id;

  const boards = {
    method: 'GET', url: '/v1/media/product-storyboards',
    headers: { authorization: 'Bearer ' + s.token, 'x-workspace-id': wsId },
  };
  assert.equal((await adminApp.inject(boards)).statusCode, 404);
  const ownBoards = await userApp.inject(boards);
  assert.equal(ownBoards.statusCode, 200, ownBoards.body);
  assert.deepEqual(ownBoards.json().items, []);

  const imp = await userApp.inject({
    method: 'POST', url: '/v1/cs/shops/import-cookie',
    headers: { origin: 'http://web-user.local', authorization: 'Bearer ' + s.token, 'x-workspace-id': wsId },
    payload: { platform: 'pdd', shopName: '跨域测试店', cookieText: 'PASS_ID=split1' },
  });
  assert.equal(imp.statusCode, 201);
  assert.equal(imp.headers['access-control-allow-origin'], 'http://web-user.local');

  const deck = await userApp.inject({
    method: 'GET', url: '/v1/ops/deck?platform=pdd',
    headers: { origin: 'http://web-user.local', authorization: 'Bearer ' + s.token, 'x-workspace-id': wsId },
  });
  assert.equal(deck.statusCode, 200);
  assert.equal(deck.json().fleet[0].shopName, '跨域测试店');
});

test('buildSeparatedBundle produces 5 standalone self-contained folders without cross-folder refs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'fai-sep-'));
  t.after(async () => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'keep-me.txt'), 'preserve existing project files', 'utf8');
  const res = await buildSeparatedBundle(dir);
  assert.equal(await readFile(join(dir, 'keep-me.txt'), 'utf8'), 'preserve existing project files');

  assert.equal(res.pDesktop, join(dir, '01-desktop-client'));
  assert.equal(res.pUserWeb, join(dir, '02-user-web'));
  assert.equal(res.pUserApi, join(dir, '03-user-api'));
  assert.equal(res.pAdminWeb, join(dir, '04-admin-web'));
  assert.equal(res.pAdminApi, join(dir, '05-admin-api'));

  // 01-desktop-client
  assert.ok(existsSync(join(res.pDesktop, 'desktop', 'windows', 'Studio.cs')));
  assert.ok(existsSync(join(res.pDesktop, 'desktop-config.example.json')));
  assert.ok(existsSync(join(res.pDesktop, 'backend', 'src', 'local-studio.js')));
  assert.ok(existsSync(join(res.pDesktop, '前端设计审查', 'ai.html')));
  assert.ok(existsSync(join(res.pDesktop, 'start-desktop-local.ps1')));
  assert.ok(existsSync(join(res.pDesktop, 'README.md')));
  assert.ok(!existsSync(join(res.pDesktop, '前端设计审查', '商家管理后台.html')));
  assert.ok(!existsSync(join(res.pDesktop, '前端设计审查', 'platform.html')));

  // 02-user-web
  assert.ok(existsSync(join(res.pUserWeb, 'index.html')));
  assert.ok(existsSync(join(res.pUserWeb, 'native-glass-design.css')));
  assert.ok(existsSync(join(res.pUserWeb, 'studio', 'studio-config.js')));
  assert.ok(existsSync(join(res.pUserWeb, 'studio', 'cs-shops-panel.js')));
  assert.ok(existsSync(join(res.pUserWeb, 'nginx.conf')));
  assert.ok(existsSync(join(res.pUserWeb, 'Dockerfile')));
  assert.ok(existsSync(join(res.pUserWeb, 'README.md')));
  assert.ok(!existsSync(join(res.pUserWeb, 'merchant.html')));
  assert.ok(!existsSync(join(res.pUserWeb, 'studio', '商家管理后台.html')));
  assert.ok(!existsSync(join(res.pUserWeb, 'studio', 'platform.html')));
  assert.ok(!existsSync(join(res.pUserWeb, 'studio', 'merchant.js')));
  assert.ok(!existsSync(join(res.pUserWeb, 'studio', 'platform-console.js')));

  // 03-user-api
  assert.ok(existsSync(join(res.pUserApi, 'src', 'server-user.js')));
  assert.ok(existsSync(join(res.pUserApi, '.env.example')));
  assert.ok(existsSync(join(res.pUserApi, 'Dockerfile')));
  assert.ok(existsSync(join(res.pUserApi, 'start.sh')));
  assert.ok(existsSync(join(res.pUserApi, 'README.md')));
  const userDock = await readFile(join(res.pUserApi, 'Dockerfile'), 'utf8');
  assert.ok(!userDock.includes('..') && userDock.includes('src/server-user.js'));
  assert.match(userDock, /ffmpeg fonts-noto-cjk/);
  assert.match(userDock, /VIDEO_FFPROBE_PATH=\/usr\/bin\/ffprobe/);
  assert.ok(existsSync(join(res.pUserApi, 'model-providers.example.json')));

  // 04-admin-web
  assert.ok(existsSync(join(res.pAdminWeb, 'index.html')));
  assert.ok(existsSync(join(res.pAdminWeb, 'merchant.html')));
  assert.ok(existsSync(join(res.pAdminWeb, 'platform.html')));
  assert.ok(existsSync(join(res.pAdminWeb, 'studio', 'studio-config.js')));
  assert.ok(existsSync(join(res.pAdminWeb, 'nginx.conf')));
  assert.ok(existsSync(join(res.pAdminWeb, 'Dockerfile')));
  assert.ok(existsSync(join(res.pAdminWeb, 'README.md')));
  assert.ok(!existsSync(join(res.pAdminWeb, 'ai.html')));
  assert.ok(!existsSync(join(res.pAdminWeb, 'studio', 'ai.html')));

  // 05-admin-api
  assert.ok(existsSync(join(res.pAdminApi, 'src', 'server-admin.js')));
  assert.ok(existsSync(join(res.pAdminApi, '.env.example')));
  assert.ok(existsSync(join(res.pAdminApi, 'Dockerfile')));
  assert.ok(existsSync(join(res.pAdminApi, 'start.sh')));
  assert.ok(existsSync(join(res.pAdminApi, 'README.md')));
  const adminDock = await readFile(join(res.pAdminApi, 'Dockerfile'), 'utf8');
  assert.ok(!adminDock.includes('..') && adminDock.includes('src/server-admin.js'));

  const composeText = await readFile(join(dir, 'docker-compose.separated.yml'), 'utf8');
  const { services } = parse(composeText, { merge: true });
  assert.deepEqual(services.migrate.command, ['node', 'src/admin.js', 'migrate']);
  assert.equal(services.migrate.depends_on.postgres.condition, 'service_healthy');
  for (const name of ['user-api', 'admin-api']) {
    assert.equal(services[name].depends_on.migrate.condition, 'service_completed_successfully');
    assert.equal(services[name].environment.DATABASE_URL, services.migrate.environment.DATABASE_URL);
  }
  for (const web of [res.pAdminWeb, res.pUserWeb]) {
    const nginx = await readFile(join(web, 'nginx.conf'), 'utf8');
    assert.match(nginx, /^\s*proxy_pass \$\{ADMIN_API_UPSTREAM\};/m);
    assert.match(nginx, /location \/v1\/ \{ proxy_pass \$\{USER_API_UPSTREAM\};/);
  }
  assert.ok(!composeText.includes('../../Dockerfile.api'));
  for (const folder of ['./02-user-web', './03-user-api', './04-admin-web', './05-admin-api']) {
    assert.ok(composeText.includes(folder));
  }
  assert.ok(existsSync(join(dir, 'DEPLOY-SEPARATED.md')));
});

test('Playwright verifies synced /merchant shops/overview/deck and /platform overview/customer commerce on desktop & mobile', browser, async t => {
  const platformOperatorIds = new Set();
  const vault = await createModelVault({ secretHex: '3344556677889900aabbccddeeff11223344556677889900aabbccddeeff1122' });
  const { page, open, api, session, workspace } = await createStudioFixture(t, {
    platformOperatorIds,
    csLoginOptions: {
      vault,
      verifiers: {
        pdd: async (_c, { fallbackShopName }) => ({ platformShopId: 'm-pdd-1', shopName: fallbackShopName || '商家后台拼多多', accountName: 'm_pdd' }),
        douyin: async (_c, { fallbackShopName }) => ({ platformShopId: 'm-dy-1', shopName: fallbackShopName || '商家后台抖店', accountName: 'm_dy' }),
      },
    },
  });
  platformOperatorIds.add(session.account.id);

  await api('POST', '/v1/cs/shops/import-cookie', { platform: 'pdd', accountRole: 'cs', shopName: '商家后台拼多多', cookieText: 'PASS_ID=mp1' });
  await api('POST', '/v1/cs/shops/import-cookie', { platform: 'douyin', shopName: '商家后台抖店', cookieText: 'sessionid=md1' });

  await open('/merchant#overview', '#merchantContent');
  await page.locator('#merchantContent').getByText('三平台店铺与 AI 客服/运营').waitFor();
  await page.locator('#merchantContent').getByText('商家后台拼多多').count();

  await open('/merchant#shops', '[data-cs-shops-root]');
  await page.waitForSelector('.cs-platform-section[data-plat-section="pdd"]');
  await page.waitForSelector('.cs-platform-section[data-plat-section="douyin"]');
  await page.waitForSelector('[data-form="shop-add"]');
  assert.equal(await page.locator('a[href="https://mms.pinduoduo.com/"]').count(), 0);

  await open('/merchant#commerce/deck', '[data-ops-deck-root]');
  await page.waitForSelector('.ops-fleet-item');

  await page.goto(new URL('/platform#overview', page.url()).href, { waitUntil: 'commit' });
  await page.locator('#platformContent').getByText('三平台店铺与 AI 运营总览').waitFor();

  await page.goto(new URL(`/platform#customers/${workspace}/commerce`, page.url()).href, { waitUntil: 'commit' });
  await page.locator('#platformContent').getByText('商家后台拼多多').waitFor();
  await page.locator('#platformContent').getByText('拼多多独立区（1 家）').waitFor();
  await page.locator('#platformContent').getByText('抖店独立区（1 家）').waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});
