import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres, row, rows } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { confirmContender, holdAfter } from '../test-support/merchant-race.js';

test('dedicated project and trial writes hold canonical member eligibility through the tenant commit', async t => {
  const controlUrl = process.env.FAI_TEST_CUTOVER_CONTROL_URL;
  const tenantUrl = process.env.FAI_TEST_DEDICATED_DATABASE_URL;
  assert.equal(Boolean(controlUrl), Boolean(tenantUrl), 'Dedicated PG tests require both isolated databases');
  if (process.env.FAI_TEST_DATABASE_URL) assert.ok(controlUrl && tenantUrl);
  if (controlUrl) assert.notEqual(controlUrl, tenantUrl);
  const control = controlUrl ? postgres(controlUrl) : new PGlite();
  const tenant = tenantUrl ? postgres(tenantUrl) : new PGlite();
  let app;
  t.after(async () => { await app?.close(); await tenant.close(); await control.close(); });
  await migrate(control);
  await migrate(tenant);
  app = await buildAuthTestApp({ db: control, providers: createProviders(), dedicatedDatabases: new Map([['tenant',tenant]]) });
  const payload = await registrationPayload(app, { email: randomUUID() + '@example.test', displayName:'企业负责人',
    password:'dedicated-member-test', type:'enterprise', workspaceName:'授权竞态验收' });
  const signup = await app.inject({ method:'POST', url:'/v1/auth/register', payload });
  assert.equal(signup.statusCode,201,signup.body);
  const session = signup.json();
  const workspace = session.workspaces[0].id, id = randomUUID();
  const headers = { authorization:'Bearer ' + session.token, 'x-workspace-id':workspace };
  const send = (method,url,payload) => app.inject({method,url,headers,payload});
  await control.query("INSERT INTO accounts(id,email,password_hash,display_name,account_type) VALUES ($1,$2,'unused','成员','personal')",
    [id,id+'@example.test']);
  await control.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES ($1,$2,'member')",[workspace,id]);
  await cutoverWorkspace(control,tenant,workspace,'tenant');
  const project = await send('POST','/v1/projects',{name:'独立库项目'});
  assert.equal(project.statusCode,201,project.body);
  const grant = () => send('PUT','/v1/projects/'+project.json().id+'/members/'+id);
  const trial = () => send('PUT','/v1/merchant/features/copywriting',{
    enabled:true,mode:'trial',version:'builtin',revision:0,memberIds:[id],
  });
  const memberState = state => send('PATCH','/v1/members/'+id+'/state',{state});
  if (controlUrl) {
    const held = holdAfter(control,/UPDATE memberships SET state/,true);
    const suspension = memberState('suspended');
    let pendingGrant, pendingTrial;
    try {
      const pid = await held.entered;
      // Both handlers opened the tenant while the uncommitted suspension still looked active there.
      pendingGrant = grant();
      pendingTrial = trial();
      const early = response => assert.fail('Tenant write bypassed canonical membership lock: ' + response.statusCode);
      await Promise.race([confirmContender(control,pid,2),pendingGrant.then(early),pendingTrial.then(early)]);
    } finally {
      held.release();
      await Promise.allSettled([suspension,pendingGrant,pendingTrial]);
    }
    assert.equal((await suspension).statusCode,200);
    assert.equal((await pendingGrant).statusCode,404);
    assert.equal((await pendingTrial).statusCode,400);
  } else {
    // Model a tenant snapshot taken just before the canonical state changed.
    await control.query("UPDATE memberships SET state='suspended' WHERE workspace_id=$1 AND account_id=$2",[workspace,id]);
    assert.equal((await grant()).statusCode,404);
    assert.equal((await trial()).statusCode,400);
  }
  assert.deepEqual(await rows(tenant,'SELECT account_id FROM project_members WHERE workspace_id=$1',[workspace]),[]);
  assert.deepEqual(await rows(tenant,'SELECT account_id FROM merchant_plugin_members WHERE workspace_id=$1',[workspace]),[]);
  const audits = () => rows(tenant,`SELECT action FROM merchant_events WHERE workspace_id=$1
    AND action IN ('project.access-granted','feature.policy-changed') ORDER BY action`,[workspace]);
  assert.deepEqual(await audits(),[]);

  for (const [write,checkpoint,status] of [[grant,/INSERT INTO project_members/,204],[trial,/INSERT INTO merchant_plugin_members/,200]]) {
    assert.equal((await memberState('active')).statusCode,200);
    if (!controlUrl) {
      assert.equal((await write()).statusCode,status);
      assert.equal((await memberState('suspended')).statusCode,200);
      continue;
    }
    const held = holdAfter(tenant,checkpoint,true);
    const writing = write();
    let suspending;
    try {
      await held.entered;
      const identity = await row(control,`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
        AND state='idle in transaction' AND query LIKE '%FOR SHARE%'`);
      assert.ok(identity,'Canonical eligibility must remain locked while the tenant write is uncommitted');
      suspending = memberState('suspended');
      await Promise.race([confirmContender(control,identity.pid),
        suspending.then(() => assert.fail('Suspension passed an uncommitted tenant grant'))]);
    } finally {
      held.release();
      await Promise.allSettled([writing,suspending]);
    }
    assert.equal((await writing).statusCode,status);
    assert.equal((await suspending).statusCode,200);
  }
  assert.deepEqual((await audits()).map(entry => entry.action),['feature.policy-changed','project.access-granted']);
  assert.deepEqual(await rows(control,'SELECT account_id FROM project_members WHERE workspace_id=$1',[workspace]),[]);
  assert.deepEqual(await rows(control,'SELECT account_id FROM merchant_plugin_members WHERE workspace_id=$1',[workspace]),[]);
});
