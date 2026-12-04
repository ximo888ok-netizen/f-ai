import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { dispatchSchedule } from '../src/schedules.js';
import { provisionCredits } from '../src/wallet.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('owners manage recurring schedules and organize task records without changing execution history', async t => {
  const db = new PGlite(), providers = createProviders(), shops = new Map();
  let app;
  t.after(async () => { await app?.close(); await db.close(); });
  await migrate(db);
  app = await buildAuthTestApp({ db, providers, shops });
  async function call(method, url, status, headers, payload) {
    const res = await app.inject({ method, url, headers, payload });
    assert.equal(res.statusCode, status, res.body);
    return res.body ? res.json() : null;
  }
  async function register(name) {
    const session = await call('POST', '/v1/auth/register', 201, {}, await registrationPayload(app, {
      type:'personal', email:randomUUID()+'@example.test', displayName:name, password:'scheduled-record-test'
    }));
    return { authorization:'Bearer '+session.token, 'x-workspace-id':session.workspaces[0].id, account:session.account.id };
  }
  const owner = await register('owner'), other = await register('other');
  const project = await call('POST','/v1/projects',201,owner,{name:'日报'});
  await provisionCredits(db, owner['x-workspace-id'], owner.account, 100, randomUUID());
  const input = {capabilityId:'copywriting.detect-terms',mode:'workflow',parameters:{content:'示例'}};
  const body = {...input, idempotencyKey:randomUUID(),runAt:new Date(Date.now()+3600000).toISOString(),
    title:'首份日报',recurrence:{kind:'interval',minutes:60},projectId:project.id};
  const created = await call('POST','/v1/schedules',201,owner,body);
  assert.equal(created.title, body.title);
  assert.deepEqual(created.recurrence,body.recurrence);
  assert.equal((await call('POST','/v1/schedules',200,owner,body)).id,created.id);
  const url = '/v1/schedules/'+created.id;
  await call('GET',url,404,other);
  await call('PATCH',url,200,owner,{...body,title:'新日报',paused:true});
  await db.query("UPDATE schedules SET run_at=now()-interval '1 minute' WHERE id=$1",[created.id]);
  assert.equal(await dispatchSchedule({db,providers,shops}),false);
  await call('POST',url+'/pause',409,owner,{paused:false,revision:created.revision});
  const resumed=await call('POST',url+'/pause',200,owner,{paused:false,revision:created.revision+1});
  assert.equal(resumed.paused,false);
  assert.ok(Date.parse(resumed.runAt)>Date.now());
  await db.query("UPDATE schedules SET run_at=now()-interval '1 minute' WHERE id=$1",[created.id]);
  assert.equal(await dispatchSchedule({db,providers,shops}),true);
  assert.equal(await dispatchSchedule({db,providers,shops}),false);
  const next = await call('GET',url,200,owner);
  assert.equal(next.state,'pending');
  assert.equal(next.source,'project');
  assert.ok(next.lastTaskId);
  assert.ok(Date.parse(next.runAt)>Date.now());
  const taskUrl = '/v1/tasks/'+next.lastTaskId;
  await call('PATCH',taskUrl+'/record',404,other,{title:'foreign'});
  const renamed = await call('PATCH',taskUrl+'/record',200,owner,{title:'执行日报',pinned:true,groupProjectId:null});
  assert.equal(renamed.title,'执行日报');
  assert.equal(renamed.groupProjectId,null);
  assert.equal(renamed.projectId,project.id);
  await call('POST','/v1/tasks/records/batch',409,owner,{ids:[renamed.id],action:'delete'});
  await call('POST','/v1/tasks/records/batch',200,owner,{ids:[renamed.id],action:'archive'});
  assert.equal((await call('GET','/v1/tasks',200,owner)).items.length,0);
  assert.equal((await call('GET','/v1/tasks?archived=true',200,owner)).items[0].id,renamed.id);
  await call('POST','/v1/tasks/records/batch',200,owner,{ids:[renamed.id],action:'restore'});
  await call('POST','/v1/schedules/delete',404,owner,{ids:[created.id,randomUUID()]});
  assert.equal((await call('GET',url,200,owner)).state,'pending');
  await call('POST','/v1/schedules/delete',200,owner,{ids:[created.id]});
  assert.equal((await call('GET','/v1/schedules',200,owner)).items.length,0);
  const {projectId,...withoutProject}=body;
  const daily=await call('POST','/v1/schedules',201,owner,{...withoutProject,idempotencyKey:randomUUID(),
    recurrence:{kind:'daily',timezone:'America/New_York'}});
  assert.equal(daily.source,'cloud');
  await db.query("UPDATE schedules SET run_at=now()-interval '8 days' WHERE id=$1",[daily.id]);
  await dispatchSchedule({db,providers,shops});
  const calendar=await call('GET','/v1/schedules/'+daily.id,200,owner);
  assert.equal(calendar.state,'pending');
  assert.ok(Date.parse(calendar.runAt)>Date.now());
  await db.query("UPDATE schedules SET run_at=now()-interval '2 days', valid_until=now()-interval '1 day' WHERE id=$1",[daily.id]);
  await dispatchSchedule({db,providers,shops});
  assert.equal((await call('GET','/v1/schedules/'+daily.id,200,owner)).state,'cancelled');
});
