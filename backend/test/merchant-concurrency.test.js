import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres, row, rows } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { dispatchSchedule } from '../src/schedules.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { confirmContender, holdAfter } from '../test-support/merchant-race.js';

async function fixture(t) {
  const url = process.env.FAI_TEST_DATABASE_URL;
  const db = url ? postgres(url) : new PGlite();
  const providers = createProviders(), shops = new Map();
  let app;
  t.after(async () => { await app?.close(); await db.close(); });
  await migrate(db);
  app = await buildAuthTestApp({ db, providers, shops });
  async function send(method, url, status, session, payload) {
    const result = await app.inject({ method, url, headers: session?.headers, payload });
    assert.equal(result.statusCode, status, method + ' ' + url + ' returned ' + result.statusCode);
    return result.body ? result.json() : null;
  }
  async function register(type) {
    const email = randomUUID() + '@example.test';
    const payload = await registrationPayload(app, { email, displayName: 'Member', type,
      workspaceName: 'Test workspace', password: 'merchant-fixture-password' });
    const session = await send('POST', '/v1/auth/register', 201, undefined, payload);
    const workspace = session.workspaces[0].id;
    return { id: session.account.id, email, workspace, headers: {
      authorization: 'Bearer ' + session.token, 'x-workspace-id': workspace,
    } };
  }
  const owner = await register('enterprise');
  const person = await register('personal');
  const invite = await send('POST', '/v1/invitations', 201, owner, { email: person.email, role: 'member' });
  const accept = status => send('POST', '/v1/invitations/accept', status, person, { token: invite.token });
  const member = { ...person, workspace: owner.workspace, headers: { ...person.headers, 'x-workspace-id': owner.workspace } };
  const audits = target => rows(db, `SELECT action,detail FROM merchant_events
    WHERE workspace_id=$1 AND target_id=$2 ORDER BY action`, [owner.workspace, target]);
  return { db, providers, shops, send, owner, person, member, invite, accept, audits };
}

async function contend(db, checkpoint, first, second) {
  const hold = holdAfter(db, checkpoint);
  const leading = first();
  let following;
  try {
    const pid = await Promise.race([hold.entered, leading.then(() => assert.fail('First operation missed its checkpoint'))]);
    following = second();
    // Capture early completion/failure as well as actual wait edges. The PGlite
    // path releases immediately because its single DB connection serializes writes.
    await Promise.race([confirmContender(db, pid), following.then(() => assert.fail('Contender completed before release'))]);
  } finally {
    hold.release();
    await Promise.allSettled([leading, following]);
  }
  return Promise.all([leading, following]);
}

test('two invitation acceptances create one membership, wallet and acceptance audit', async t => {
  const { db, invite, accept, owner, member, audits } = await fixture(t);
  const [accepted] = await contend(db, /UPDATE invitations SET accepted_at/, () => accept(200), () => accept(404));
  assert.equal(accepted.workspaceId, owner.workspace);
  const keys = [owner.workspace, member.id];
  assert.deepEqual(await rows(db, 'SELECT role,state FROM memberships WHERE workspace_id=$1 AND account_id=$2', keys),
    [{ role: 'member', state: 'active' }]);
  assert.deepEqual(await rows(db, 'SELECT balance,reserved FROM wallets WHERE workspace_id=$1 AND account_id=$2', keys),
    [{ balance: 0, reserved: 0 }]);
  assert.deepEqual((await audits(invite.id)).map(entry => entry.action), ['invitation.accepted', 'invitation.created']);
});

test('project revocation observes the concurrent grant and a suspended member cannot be granted access again', async t => {
  const { db, owner, member, send, accept, audits } = await fixture(t);
  await accept(200);
  const project = await send('POST', '/v1/projects', 201, owner, { name: 'Review' });
  const path = '/v1/projects/' + project.id;
  const grant = status => send('PUT', path + '/members/' + member.id, status, owner);
  const revoke = () => send('DELETE', path + '/members/' + member.id, 204, owner);
  await contend(db, /INSERT INTO project_members/, () => grant(204), revoke);
  await revoke();
  await send('GET', path, 404, member);
  const suspend = () => send('PATCH', '/v1/members/' + member.id + '/state', 200, owner, { state: 'suspended' });
  await contend(db, /UPDATE memberships SET state/, suspend, () => grant(404));
  assert.deepEqual((await send('GET', path + '/members', 200, owner)).items, []);
  assert.equal((await send('GET', path, 403, member)).error.code, 'MEMBER_SUSPENDED');
  assert.deepEqual((await audits(project.id)).map(entry => entry.action),
    ['project.access-granted', 'project.access-revoked', 'project.created']);
  assert.deepEqual((await audits(member.id)).map(entry => entry.action), ['member.state-changed']);
});

test('two trial editors using one revision store only the winning policy, audience and audit', async t => {
  const { db, owner, member, send, accept, audits } = await fixture(t);
  await accept(200);
  const feature = async () => (await send('GET', '/v1/merchant/features', 200, owner)).items.find(f => f.id === 'copywriting');
  const before = await feature();
  const update = (memberId, status) => send('PUT', '/v1/merchant/features/copywriting', status, owner, {
    enabled: true, mode: 'trial', version: before.version, revision: before.revision, memberIds: [memberId],
  });
  const [winning, stale] = await contend(db, /UPDATE plugin_settings SET enabled/, () => update(member.id, 200), () => update(owner.id, 409));
  assert.equal(stale.error.code, 'FEATURE_CHANGED');
  assert.equal(winning.revision, before.revision + 1);
  const stored = await feature();
  assert.equal(stored.revision, winning.revision);
  assert.deepEqual(stored.memberIds, [member.id]);
  const changes = await audits('copywriting');
  assert.deepEqual(changes.map(entry => entry.action), ['feature.policy-changed']);
  assert.deepEqual(changes[0].detail.current.members, [member.id]);
});

test('accepted enterprise work settles once after suspension, future dispatch fails and personal work still runs', async t => {
  const f = await fixture(t);
  const { db, owner, person, member, send } = f;
  await f.accept(200);
  for (const workspace of [owner.workspace, person.workspace]) {
    await provisionCredits(db, workspace, member.id, 20, randomUUID());
  }
  const input = () => ({ capabilityId: 'copywriting.detect-terms', mode: 'workflow',
    parameters: { content: '商品详情' }, idempotencyKey: randomUUID() });
  const accepted = await send('POST', '/v1/tasks', 202, member, input());
  const schedule = await send('POST', '/v1/schedules', 201, member, { ...input(), runAt: new Date(Date.now() + 600000).toISOString() });
  await send('PATCH', '/v1/members/' + member.id + '/state', 200, owner, { state: 'suspended' });
  assert.equal((await send('POST', '/v1/tasks', 403, member, input())).error.code, 'MEMBER_SUSPENDED');
  await db.query("UPDATE schedules SET run_at=now()-interval '1 minute' WHERE id=$1", [schedule.id]);
  assert.equal(await dispatchSchedule(f), true);
  assert.deepEqual(await row(db, 'SELECT state,task_id,error_code FROM schedules WHERE id=$1', [schedule.id]),
    { state: 'failed', task_id: null, error_code: 'MEMBER_SUSPENDED' });
  const personalTask = await send('POST', '/v1/tasks', 202, person, input());
  await workOnce(f);
  await workOnce(f);
  assert.equal((await send('GET', '/v1/tasks/' + personalTask.id, 200, person)).state, 'succeeded');
  for (const [workspace, task] of [[owner.workspace, accepted], [person.workspace, personalTask]]) {
    const args = [workspace, member.id];
    assert.deepEqual(await rows(db, 'SELECT id,state FROM tasks WHERE workspace_id=$1 AND account_id=$2', args),
      [{ id: task.id, state: 'succeeded' }]);
    const charged = await rows(db, `SELECT reference,operation,amount FROM ledger WHERE workspace_id=$1 AND account_id=$2
      AND operation IN ('reserve','settle','release') ORDER BY operation`, args);
    assert.ok(task.cost > 0);
    assert.deepEqual(charged, ['reserve', 'settle'].map(operation => ({ reference: task.id, operation, amount: task.cost })));
    assert.deepEqual(await row(db, 'SELECT balance,reserved FROM wallets WHERE workspace_id=$1 AND account_id=$2', args),
      { balance: 20 - task.cost, reserved: 0 });
  }
});
