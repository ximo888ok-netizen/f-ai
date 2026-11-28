import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { ApiError } from '../src/http.js';
import { createProviders } from '../src/providers.js';
import { dispatchSchedule } from '../src/schedules.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('merchant schedules show member dispatch and exact task settlement within the enterprise', async t => {
  const db = new PGlite(), providers = createProviders(), shops = new Map();
  let reject = false;
  providers.set('model:writer', {
    info: { id: 'writer' }, supports: cap => cap.id === 'model.chat',
    validate: (_, params) => {
      if (reject && params.messages[0].content === 'PRIVATE_REJECT') {
        throw new ApiError(422, 'PRIVATE_PROVIDER_CODE', 'PRIVATE_PROVIDER_MESSAGE');
      }
    },
    run: async () => ({ type: 'text', text: 'PRIVATE_OUTPUT' }),
  });
  let app;
  t.after(async () => { await app?.close(); await db.close(); });
  await migrate(db);
  app = await buildAuthTestApp({ db, providers, shops });

  async function send(method, url, status, headers, payload) {
    const response = await app.inject({ method, url, headers, payload });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  }
  async function register(displayName, type) {
    const session = await send('POST', '/v1/auth/register', 201, {}, await registrationPayload(app, {
      type, email: randomUUID() + '@example.test', displayName, workspaceName: displayName, password: 'merchant-schedules-test',
    }));
    return { account: session.account, headers: { authorization: 'Bearer ' + session.token, 'x-workspace-id': session.workspaces[0].id } };
  }
  const owner = await register('Schedule owner', 'enterprise');
  const admin = await register('Other enterprise', 'enterprise');
  const member = await register('Schedule writer', 'personal');
  const workspace = owner.headers['x-workspace-id'];
  const join = async (user, role) => {
    const invite = await send('POST', '/v1/invitations', 201, owner.headers, { email: user.account.email, role });
    await send('POST', '/v1/invitations/accept', 200, user.headers, { token: invite.token });
    return { ...user.headers, 'x-workspace-id': workspace };
  };
  const adminHeaders = await join(admin, 'admin'), memberHeaders = await join(member, 'member');
  const endpoint = '/v1/merchant/schedules';
  const schedules = (params = {}, headers = adminHeaders) =>
    send('GET', endpoint + '?' + new URLSearchParams(params), 200, headers);
  const activity = (params = {}, headers = adminHeaders) =>
    send('GET', '/v1/merchant/activity?' + new URLSearchParams(params), 200, headers);
  const runAt = new Date(Date.now() + 3600000).toISOString();
  const chat = content => ({ capabilityId: 'model.chat', mode: 'chat', idempotencyKey: randomUUID(),
    parameters: { messages: [{ role: 'user', content }] } });
  const schedule = (headers, content, modelId) =>
    send('POST', '/v1/schedules', 201, headers, { ...chat(content), runAt, modelId });
  await send('GET', endpoint, 401, { 'x-workspace-id': workspace });
  await send('GET', endpoint, 403, member.headers);
  await send('GET', endpoint, 403, memberHeaders);
  await send('GET', endpoint, 404, { ...owner.headers, 'x-workspace-id': admin.headers['x-workspace-id'] });
  await send('GET', endpoint + '?state=queued', 400, owner.headers);
  await send('GET', endpoint + '?limit=101', 400, owner.headers);
  await provisionCredits(db, workspace, member.account.id, 10, randomUUID());

  const submitted = await schedule(memberHeaders, 'PRIVATE_MEMBER_INPUT');
  const cancelled = await schedule(memberHeaders, 'PRIVATE_CANCELLED', 'writer');
  const noCredits = await schedule(owner.headers, 'PRIVATE_NO_CREDITS', 'writer');
  const rejected = await schedule(memberHeaders, 'PRIVATE_REJECT', 'writer');
  const outside = await schedule(admin.headers, 'PRIVATE_OTHER_TENANT');
  assert.deepEqual((await schedules({}, admin.headers)).items.map(item => item.id), [outside.id]);
  const pending = await schedules({ member: 'schedule WRITER', state: 'pending' });
  assert.deepEqual(new Set(pending.items.map(item => item.id)), new Set([submitted.id, cancelled.id, rejected.id]));
  const record = pending.items.find(item => item.id === submitted.id);
  assert.deepEqual(record, {
    id: submitted.id, memberId: member.account.id, memberName: 'Schedule writer', capabilityId: 'model.chat',
    capabilityName: 'chat', modelId: null, runAt: submitted.runAt, state: 'pending',
    taskId: null, errorCode: null, createdAt: submitted.createdAt, updatedAt: submitted.updatedAt,
  });
  assert.equal(pending.items.find(item => item.id === cancelled.id).modelId, 'writer');
  const ordered = (await schedules({ member: member.account.id })).items.map(item => item.id);
  assert.equal(ordered.length, 3);
  assert.deepEqual((await schedules({ member: member.account.id, limit: 1, offset: 1 })).items.map(item => item.id), ordered.slice(1, 2));
  assert.deepEqual((await activity()).totals, { count: '0', reserved: '0', settled: '0', released: '0' });
  assert.equal((await db.query('SELECT count(*)::int AS count FROM ledger WHERE workspace_id=$1', [workspace])).rows[0].count, 1);
  assert.deepEqual((await send('GET', '/v1/schedules', 200, owner.headers)).items.map(item => item.id), [noCredits.id]);
  await send('POST', '/v1/schedules/' + cancelled.id + '/cancel', 404, adminHeaders);
  await send('POST', '/v1/schedules/' + cancelled.id + '/cancel', 200, memberHeaders);

  reject = true;
  await db.query("UPDATE schedules SET run_at=now()-interval '1 second' WHERE id=ANY($1::uuid[])", [[submitted.id, noCredits.id, rejected.id]]);
  for (let i = 0; i < 3; i++) assert.equal(await dispatchSchedule({ db, providers, shops }), true);
  const dispatched = (await schedules({ state: 'submitted' }, owner.headers)).items;
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].id, submitted.id);
  assert.equal(dispatched[0].modelId, 'writer');
  assert.ok(dispatched[0].taskId);
  const failures = (await schedules({ state: 'failed' })).items;
  assert.equal(failures.find(item => item.id === noCredits.id)?.errorCode, 'INSUFFICIENT_CREDITS');
  assert.equal(failures.find(item => item.id === rejected.id)?.errorCode, 'SCHEDULE_DISPATCH_ERROR');
  assert.ok(failures.every(item => item.taskId === null));
  assert.deepEqual((await schedules({ state: 'cancelled' })).items.map(item => item.id), [cancelled.id]);
  assert.doesNotMatch(JSON.stringify(await schedules()), /PRIVATE_|@example|"request"|"parameters"|prompt|asset|request_hash|idempotency/);

  const taskId = dispatched[0].taskId;
  const unrelated = await send('POST', '/v1/tasks', 202, memberHeaders, chat('PRIVATE_UNRELATED'));
  assert.deepEqual((await activity({ taskId })).totals, { count: '1', reserved: '2', settled: '0', released: '0' });
  await workOnce({ db, providers, shops });
  const exact = await activity({ taskId });
  assert.deepEqual(exact.totals, { count: '1', reserved: '0', settled: '2', released: '0' });
  assert.deepEqual(exact.items.map(item => item.id), [taskId]);
  assert.equal(exact.items[0].state, 'succeeded');
  assert.equal((await activity({ taskId }, admin.headers)).totals.count, '0');
  assert.equal((await activity({ taskId: unrelated.id })).totals.count, '1');
  await send('GET', '/v1/merchant/activity?taskId=' + taskId.slice(0, 12), 400, owner.headers);
  await send('GET', '/v1/tasks/' + taskId, 404, owner.headers);
});
