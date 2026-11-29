import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, rows } from '../src/db.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('a deployment operator can pause a customer capability with an auditable override', async t => {
  const db = new PGlite();
  let app;
  t.after(async () => { await app?.close(); await db.close(); });
  await migrate(db);
  app = await buildAuthTestApp({db, platformOperatorIds:new Set()});
  async function register(type) {
    const response = await app.inject({method:'POST',url:'/v1/auth/register',payload:await registrationPayload(app,{
      email:randomUUID()+'@example.test',password:'platform-isolation-fixture',displayName:type,type,
      ...(type==='enterprise' ? {workspaceName:'平台验收客户'} : {}),
    })});
    assert.equal(response.statusCode,201,response.body);
    return response.json();
  }
  const [operator, customer, other] = [await register('personal'),await register('enterprise'),await register('enterprise')];
  await app.close();
  app = await buildAuthTestApp({db, platformOperatorIds:new Set([operator.account.id])});
  const workspace = customer.workspaces[0].id;
  const target = '/v1/platform/customers/'+workspace+'/features/image';
  const invoke = (method, url, session, payload, workspaceId) => app.inject({method,url,payload,headers:{
    ...(session ? {authorization:'Bearer '+session.token} : {}),...(workspaceId ? {'x-workspace-id':workspaceId} : {}),
  }});
  const call = async (expected, ...args) => {
    const response = await invoke(...args);
    assert.equal(response.statusCode,expected,response.body);
    return response.json();
  };
  await call(401,'GET','/v1/platform/context');
  await call(403,'GET','/v1/platform/context',customer);
  await call(403,'GET','/v1/platform/accounts',customer);
  await call(403,'PUT',target,customer,{enabled:false,revision:0,reason:'配送故障'});
  const access = await call(200,'GET','/v1/platform/context',operator);
  assert.equal(access.account.id,operator.account.id);
  assert.equal(access.role,'platform_operator');
  const found = await call(200,'GET','/v1/platform/accounts?query='+encodeURIComponent(customer.account.email),operator);
  assert.deepEqual(found.items.map(item=>item.id),[customer.account.id]);
  assert.equal(found.items[0].activeWorkspaces,1);
  assert.equal(Object.hasOwn(found.items[0],'email'),false);
  await call(404,'GET','/v1/merchant/context',operator,undefined,workspace);
  await call(404,'PUT',target.replace(workspace,randomUUID()),operator,{enabled:false,revision:0,reason:'配送故障'});
  await call(400,'PUT',target,operator,{enabled:false,revision:0,reason:'   '});
  const pause = {enabled:false,revision:0,reason:'供应商故障，暂停新增任务'};
  assert.deepEqual(await call(200,'PUT',target,operator,pause),{id:'image',enabled:false,revision:1});
  assert.deepEqual(await call(200,'PUT',target,operator,pause),{id:'image',enabled:false,revision:1});
  await call(409,'PUT',target,operator,{...pause,reason:'不同的原因'});
  await call(409,'PUT',target,operator,{enabled:true,revision:0,reason:'版本已失效'});
  const directory = async session => (await call(200,'GET','/v1/plugins',session,undefined,session.workspaces[0].id)).items.find(item=>item.id==='image');
  assert.equal((await directory(customer)).enabled,false);
  assert.equal((await directory(customer)).platformDisabled,true);
  assert.equal((await directory(other)).enabled,true);
  await call(409,'PUT','/v1/plugins/image/state',customer,{enabled:true},workspace);
  const blocked = await call(409,'POST','/v1/tasks',customer,{
    capabilityId:'image.main-image',mode:'chat',parameters:{prompt:'验收'},idempotencyKey:randomUUID(),
  },workspace);
  assert.equal(blocked.error.code,'PLUGIN_DISABLED');
  const localPolicy = {enabled:false,mode:'all',version:'builtin',revision:0,memberIds:[]};
  await call(200,'PUT','/v1/merchant/features/image',customer,localPolicy,workspace);
  assert.equal((await directory(customer)).enabled,false);
  assert.deepEqual(await call(200,'PUT',target,operator,{enabled:true,revision:1,reason:'供应商已恢复'}),{id:'image',enabled:true,revision:2});
  assert.equal((await directory(customer)).enabled,false);
  await call(200,'PUT','/v1/merchant/features/image',customer,{...localPolicy,enabled:true,revision:1},workspace);
  assert.equal((await directory(customer)).enabled,true);
  const events = await rows(db,"SELECT actor_id,detail FROM merchant_events WHERE workspace_id=$1 AND action='platform.feature-availability' ORDER BY occurred_at,id",[workspace]);
  assert.equal(events.length,2);
  assert.ok(events.every(event=>event.actor_id===operator.account.id));
  assert.ok(events.some(event=>event.detail.reason===pause.reason));
  const audit = await call(200,'GET','/v1/merchant/audit-events?targetId=image',customer,undefined,workspace);
  assert.ok(audit.items.some(item=>item.action==='platform.feature-availability' && item.detail.enabled===false));
  assert.ok(audit.items.every(item=>!Object.hasOwn(item.detail,'reason')));
});
