import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { postgres, row } from '../src/db.js';
import { buildAuthTestApp, captchaPayload, deliveredCode } from '../test-support/identity-fixture.js';

test('a fresh deployment can initialize one local owner and ledger without exposed passwords or fake verification', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fai-first-account-'));
  const databaseUrl = process.env.FAI_TEST_DATABASE_URL;
  const password = 'bootstrap-fixture-password';
  const username = 'owner-fixture', email = 'owner-fixture@example.test', phone = '+12025550185';
  function command() {
    return spawnSync(process.execPath, [fileURLToPath(new URL('../src/bootstrap-account.js', import.meta.url)),
      '--username', username, '--email', email, '--workspace', 'Fresh workspace', '--credits', '40',
      ...(databaseUrl ? [] : ['--local'])], {
      env: { ...process.env, FAI_DESKTOP_STATE_DIR: directory, ...(databaseUrl && { DATABASE_URL: databaseUrl }) },
      input: password + '\n', encoding: 'utf8', windowsHide: true, timeout: 30000,
    });
  }
  let db, app;
  try {
    const first = command();
    assert.equal(first.status, 0, first.error?.message ?? first.stderr);
    assert.ok(!(first.stdout + first.stderr).includes(password));
    const {accountId, workspaceId} = JSON.parse(first.stdout);
    const second = command();
    assert.equal(second.status, 1, second.error?.message ?? second.stderr);
    assert.match(second.stderr, /already contains an account/);
    assert.ok(!(second.stdout + second.stderr).includes(password));

    db = databaseUrl ? postgres(databaseUrl) : new PGlite(join(directory, 'database'));
    const identity = await row(db, 'SELECT phone, phone_verified_at, email_verified_at, password_hash FROM accounts WHERE id=$1', [accountId]);
    assert.equal(identity.phone, null);
    assert.equal(identity.phone_verified_at, null);
    assert.equal(identity.email_verified_at, null);
    assert.notEqual(identity.password_hash, password);
    assert.deepEqual(await row(db, "SELECT operation,amount,reference FROM ledger WHERE workspace_id=$1 AND account_id=$2",
      [workspaceId, accountId]), { operation: 'credit', amount: 40, reference: 'first-account' });

    app = await buildAuthTestApp({ db });
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login',
      payload: { identifier: username, password, ...await captchaPayload(app) } });
    assert.equal(login.statusCode, 200, login.body);
    assert.deepEqual(login.json().workspaces, [{ id: workspaceId, name: 'Fresh workspace', kind: 'enterprise', role: 'owner' }]);
    assert.equal(login.json().account.id, accountId);
    const wallet = await app.inject({ url: '/v1/credits/wallet', headers: {
      authorization: 'Bearer ' + login.json().token, 'x-workspace-id': workspaceId,
    } });
    assert.equal(wallet.statusCode, 200, wallet.body);
    assert.deepEqual(wallet.json(), { balance: 40, available: 40, reserved: 0 });
    const flowId = randomUUID(), purpose = 'recovery';
    for (const [channel, target] of [['sms', phone], ['email', email]]) {
      const sent = await app.inject({ method: 'POST', url: '/v1/auth/verification-codes',
        payload: { flowId, purpose, channel, target, ...await captchaPayload(app) } });
      assert.equal(sent.statusCode, 200, sent.body);
    }
    const recovery = await app.inject({ method: 'POST', url: '/v1/auth/reset-password', payload: {
      email, phone, flowId, password: 'replacement-fixture-password',
      phoneCode: deliveredCode(app, 'sms', phone), emailCode: deliveredCode(app, 'email', email),
    } });
    assert.equal(recovery.statusCode, 400, recovery.body);
    assert.equal(recovery.json().error.code, 'PASSWORD_RECOVERY_UNAVAILABLE');
  } finally {
    try { await app?.close(); } finally {
      await db?.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
});
