import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db.js';
import { studioEntry } from '../../前端设计审查/studio-entry.js';

const trial = { identifier: '10086', password: '10086' };
const loginPath = '/v1/auth/desktop-trial';
const productsPath = '/v1/studio/products';
const cookieMode = { 'x-fai-studio-session': 'cookie' };

async function withDevice(stateDir, run, options = {}) {
  await mkdir(stateDir, { recursive: true });
  const db = new PGlite(join(stateDir, 'database'));
  let app;
  try {
    await migrate(db);
    app = await buildApp({ db, stateDir, loopbackOnly: true, desktopTrial: true, ...options });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const api = (path, method = 'GET', headers = {}, body) => fetch(origin + path, {
      method, headers: { ...cookieMode, ...headers, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    await run(api, db);
  } finally {
    await app?.close();
    await db.close();
  }
}

async function signIn(api) {
  const response = await api(loginPath, 'POST', {}, trial);
  assert.equal(response.status, 200);
  const { account, workspaces, token } = await response.json();
  assert.equal(token, null);
  assert.equal(workspaces.length, 1);
  return {
    cookie: response.headers.get('set-cookie').split(';')[0],
    'x-fai-studio-account': account.id,
    'x-workspace-id': workspaces[0].id,
  };
}

test('only the device trial form offers the public local credentials', () => {
  const local = studioEntry('login', false, true);
  const regular = studioEntry('login', false);
  assert.match(local, /name="identifier"[^>]*value="10086"/);
  assert.match(local, /name="password"[^>]*value="10086"/);
  assert.doesNotMatch(regular, /10086/);
});

test('each data directory retains its own products and sessions across local service restarts', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fai-trial-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const firstDir = join(root, 'first');
  const secondDir = join(root, 'second');
  let first, second, firstItem;

  await withDevice(firstDir, async api => {
    assert.equal((await api(loginPath, 'POST', {}, { ...trial, password: 'invalid' })).status, 401);
    assert.equal((await api(loginPath, 'POST', { origin: 'https://other.invalid' }, trial)).status, 403);
    first = await signIn(api);
    assert.equal((await api('/v1/platform/context', 'GET', first)).status, 403);
    const saved = await api(productsPath, 'POST', first, { sku: 'trial-sku', name: '设备一商品' });
    assert.equal(saved.status, 201);
    firstItem = await saved.json();
    assert.deepEqual((await (await api(productsPath, 'GET', first)).json()).items, [firstItem]);
  });

  await withDevice(secondDir, async api => {
    second = await signIn(api);
    assert.notEqual(second['x-workspace-id'], first['x-workspace-id']);
    assert.equal((await api(productsPath, 'GET', first)).status, 401);
    assert.equal((await api(productsPath, 'GET', { ...second, 'x-workspace-id': first['x-workspace-id'] })).status, 404);
    assert.deepEqual((await (await api(productsPath, 'GET', second)).json()).items, []);
    assert.equal((await api(productsPath, 'POST', second, { sku: 'trial-sku', name: '设备二商品' })).status, 201);
  });

  await withDevice(firstDir, async (api, db) => {
    const again = await signIn(api);
    assert.equal(again['x-workspace-id'], first['x-workspace-id']);
    assert.equal((await api(productsPath, 'GET', second)).status, 401);
    assert.deepEqual((await (await api(productsPath, 'GET', first)).json()).items, [firstItem]);
    assert.deepEqual((await (await api(productsPath, 'GET', again)).json()).items, [firstItem]);
    await db.query("INSERT INTO workspaces (id,kind,name) VALUES ($1,'enterprise','Another workspace')", [randomUUID()]);
    assert.equal((await api(loginPath, 'POST', {}, trial)).status, 409);
  });
});

test('ordinary servers and occupied local databases do not accept the trial sign-in', async t => {
  const root = await mkdtemp(join(tmpdir(), 'fai-trial-guards-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await withDevice(root, async api => {
    assert.equal((await api(loginPath, 'POST', {}, trial)).status, 404);
    assert.equal((await api('/v1/auth/login', 'POST', {}, { ...trial, captchaId: randomUUID(), captchaAnswer: '0' })).status, 400);
  }, { loopbackOnly: false });
  await withDevice(root, async (api, db) => {
    await db.query(`INSERT INTO accounts (id,email,password_hash,display_name,account_type)
      VALUES ($1,'existing@example.invalid','unused','Existing','personal')`, [randomUUID()]);
    const denied = await api(loginPath, 'POST', {}, trial);
    assert.equal(denied.status, 409);
    assert.equal((await denied.json()).error.code, 'EXISTING_ACCOUNTS');
  });
});
