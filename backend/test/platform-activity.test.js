import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('platform support reads customer tasks, the original ledger and audit history', async t => {
  const db = new PGlite(), dedicated = new PGlite();
  const dedicatedDatabases = new Map([['activity', dedicated]]);
  const platformOperatorIds = new Set();
  const providers = createProviders();
  providers.set('model:activity-writer', {
    info: { id: 'activity-writer', capabilities: ['model.chat'] },
    supports: capability => capability.id === 'model.chat',
    run: async () => ({ type: 'text', text: 'PRIVATE_TASK_OUTPUT' }),
  });
  let app;
  t.after(async () => { await app?.close(); await dedicated.close(); await db.close(); });
  await migrate(db);
  await migrate(dedicated);
  app = await buildAuthTestApp({ db, providers, dedicatedDatabases, platformOperatorIds });

  async function send(status, method, url, session, payload, workspaceHeader) {
    const headers = session ? { authorization: 'Bearer ' + session.token } : {};
    if (workspaceHeader) headers['x-workspace-id'] = workspaceHeader;
    const response = await app.inject({ method, url, headers, payload });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  }

  const register = (name, type) => registrationPayload(app, {
    type, email: name.toLowerCase() + '@example.test', displayName: name, workspaceName: name,
    password: 'platform-activity-fixture',
  }).then(payload => send(201, 'POST', '/v1/auth/register', null, payload));
  const operator = await register('Operator', 'personal');
  const owner = await register('Customer', 'enterprise');
  const other = await register('Other', 'enterprise');
  platformOperatorIds.add(operator.account.id);
  const workspace = owner.workspaces[0].id;
  const otherWorkspace = other.workspaces[0].id;
  const base = id => '/v1/platform/customers/' + id;
  const get = (suffix, id = workspace) => send(200, 'GET', base(id) + '/' + suffix, operator, undefined, otherWorkspace);

  await t.test('checks the operator before revealing whether a workspace exists', async () => {
    for (const suffix of ['activity', 'ledger', 'audit']) {
      await send(401, 'GET', base(workspace) + '/' + suffix);
      await send(403, 'GET', base(workspace) + '/' + suffix, owner);
      const missing = base(randomUUID()) + '/' + suffix;
      await send(403, 'GET', missing, owner);
      await send(404, 'GET', missing, operator);
    }
  });

  await provisionCredits(db, workspace, owner.account.id, 30, 'activity-grant');
  await provisionCredits(db, otherWorkspace, other.account.id, 20, 'other-activity-grant');
  const submit = (session, workspaceId) => send(202, 'POST', '/v1/tasks', session, {
    capabilityId: 'model.chat', mode: 'chat',
    parameters: { messages: [{ role: 'user', content: 'PRIVATE_TASK_INPUT' }] }, idempotencyKey: randomUUID(),
  }, workspaceId);
  const settled = await submit(owner, workspace);
  await workOnce({ db, providers, shops: new Map() });
  const foreign = await submit(other, otherWorkspace);

  await t.test('returns scoped task metadata and exact task matches in a shared database', async () => {
    const report = await get('activity?taskId=' + settled.id + '&state=succeeded&modelId=activity-writer');
    assert.deepEqual(report.totals, { count: '1', reserved: '0', settled: '2', released: '0' });
    assert.deepEqual(report.items.map(item => item.id), [settled.id]);
    assert.deepEqual(report.items[0].modelIds, ['activity-writer']);
    assert.doesNotMatch(JSON.stringify(report), /PRIVATE_TASK_|@example\.test|idempotencyKey/);
    assert.deepEqual((await get('activity?taskId=' + foreign.id)).items, []);
    assert.deepEqual((await get('activity?taskId=' + settled.id, otherWorkspace)).items, []);
    assert.deepEqual((await get('activity?taskId=' + foreign.id, otherWorkspace)).items.map(item => item.id), [foreign.id]);
  });

  const invite = await send(201, 'POST', '/v1/invitations', owner, { email: 'audit@example.test', role: 'member' }, workspace);
  await db.query("UPDATE merchant_events SET occurred_at='2025-01-01' WHERE target_id=$1", [invite.id]);
  await cutoverWorkspace(db, dedicated, workspace, 'activity');
  const released = await submit(owner, workspace);
  await send(200, 'POST', '/v1/tasks/' + released.id + '/cancel', owner, undefined, workspace);
  const override = { enabled: false, revision: 0, reason: 'Provider incident resolved by support' };
  await send(200, 'PUT', base(workspace) + '/features/image', operator, override);

  await t.test('reads ledger operations and wallet balances after dedicated routing', async () => {
    const report = await get('activity?state=cancelled&taskId=' + released.id);
    assert.deepEqual(report.totals, { count: '1', reserved: '0', settled: '0', released: '2' });
    const first = await get('ledger?limit=2');
    const rest = await get('ledger?limit=4&offset=2');
    assert.equal(first.hasMore, true);
    assert.equal(rest.hasMore, false);
    const entries = [...first.items, ...rest.items];
    const own = await send(200, 'GET', '/v1/credits/ledger', owner, undefined, workspace);
    assert.deepEqual(entries.map(({ accountId, balance, ...entry }) => entry), own.items);
    assert.ok(entries.every(entry => entry.accountId === owner.account.id));
    assert.deepEqual(entries.map(({ operation, amount, balance, reference }) => [operation, amount, balance, reference]), [
      ['release', 2, 28, released.id], ['reserve', 2, 28, released.id],
      ['settle', 2, 28, settled.id], ['reserve', 2, 30, settled.id], ['credit', 30, 30, 'activity-grant'],
    ]);
  });

  await t.test('merges audit history across databases and resolves the platform actor from control', async () => {
    const first = await get('audit?limit=1');
    const [platformEvent] = first.items;
    const cursor = new URLSearchParams({ limit: 1, beforeAt: platformEvent.occurredAt, beforeId: platformEvent.id });
    const rest = await get('audit?' + cursor);
    assert.equal(first.hasMore, true);
    assert.equal(rest.hasMore, false);
    assert.deepEqual(platformEvent, {
      id: platformEvent.id, occurredAt: platformEvent.occurredAt,
      action: 'platform.feature-availability', actorId: operator.account.id, actorName: 'Operator',
      targetId: 'image', scope: 'workspace', reason: override.reason, enabled: false, revision: 1,
      requestId: platformEvent.requestId,
    });
    assert.match(platformEvent.requestId, /^[0-9a-f-]{36}$/i);
    assert.deepEqual(rest.items.map(({ action, actorName, targetId, scope, reason }) => ({ action, actorName, targetId, scope, reason })), [
      { action: 'invitation.created', actorName: 'Customer', targetId: invite.id, scope: 'identity', reason: null },
    ]);
    await send(400, 'GET', base(workspace) + '/audit?beforeId=' + platformEvent.id, operator);
    assert.deepEqual((await get('audit', otherWorkspace)).items, []);
  });

  await t.test('reports unavailable dedicated data explicitly', async () => {
    dedicatedDatabases.delete('activity');
    for (const suffix of ['activity', 'ledger', 'audit']) {
      const response = await send(503, 'GET', base(workspace) + '/' + suffix, operator);
      assert.equal(response.error.code, 'WORKSPACE_DATABASE_UNAVAILABLE');
    }
  });
});
