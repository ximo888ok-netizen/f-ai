import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres, row } from '../src/db.js';
import { createModelVault } from '../src/runtime-models.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { reviewer, approvedHeaders } from '../test-support/ops-approval.js';
import { startEnterpriseWorkers } from '../src/enterprise-workers.js';
import { setTimeout as sleep } from 'node:timers/promises';

test('approval is scoped, two-person, one use, revocable and ambiguous receipts require reconciliation',async t=>{
  const db=process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  let app;
  t.after(async()=>{await app?.close();await db.close();});
  await migrate(db);
  let writes=0;
  app=await buildAuthTestApp({db,serveStudio:'none',
    csLoginOptions:{vault:await createModelVault({secretHex:randomBytes(32).toString('hex')}),
      verifiers:{pdd:async()=>({platformShopId:'store-1',shopName:'测试店',accountName:'operator'})}},
    opsOptions:{pddAdFactory:()=>({
      async updateMaxCost(adId,amount){
        writes++;
        if (amount===102) throw new Error('SECRET_TEST_MARKER');
        return {success:true,ok:[adId],failed:[]};
      }
    })}});
  const payload=await registrationPayload(app,{type:'enterprise',email:randomUUID()+'@example.test',
    password:'synthetic-test-user',workspaceName:'审批测试',displayName:'测试店长'});
  const reg=await app.inject({method:'POST',url:'/v1/auth/register',payload});
  assert.equal(reg.statusCode,201,reg.body);
  const {token,workspaces}=reg.json();
  const headers={authorization:'Bearer '+token,'x-workspace-id':workspaces[0].id};
  const review=await reviewer(app,db,headers);
  const post=(url,body,h=headers)=>app.inject({method:'POST',url,payload:body,headers:h});
  const get=url=>app.inject({method:'GET',url,headers});
  const shop=(await post('/v1/cs/shops/import-cookie',{platform:'pdd',cookieText:'PASS_ID=fixture'})).json().shop;
  const url='/v1/ops/ads/update-budget';
  const b={shopId:shop.id,adId:'plan-1',maxCostYuan:100};
  const first=await post(url,b);
  assert.equal(first.statusCode,409,first.body);
  const path='/v1/ops/approvals/'+first.headers['x-ops-approval-id'];
  assert.equal((await post(path+'/decision',{decision:'approve'})).statusCode,409);
  const ready=await approvedHeaders(app,headers,review,url,b);
  assert.equal((await post(url,{...b,maxCostYuan:900},ready)).statusCode,409);
  assert.equal(writes,0);
  const results=await Promise.all(Array.from({length:6},()=>post(url,b,ready)));
  assert.deepEqual(results.map(x=>x.statusCode).sort(),[200,409,409,409,409,409]);
  assert.equal(writes,1);
  assert.equal((await get(path)).json().state,'succeeded');
  const expired={...b,maxCostYuan:101};
  const stale=await approvedHeaders(app,headers,review,url,expired);
  await db.query('UPDATE ops_approvals SET expires_at=now() WHERE id=$1',[stale['x-ops-approval-id']]);
  assert.equal((await post(url,expired,stale)).statusCode,409);
  const uncertain={...b,maxCostYuan:102};
  const allowed=await approvedHeaders(app,headers,review,url,uncertain);
  const failed=await post(url,uncertain,allowed);
  assert.equal(failed.json().error.code,'OPS_OUTCOME_UNKNOWN');
  assert.doesNotMatch(failed.body,/SECRET_TEST_MARKER/);
  assert.equal((await post(url,uncertain,allowed)).statusCode,409);
  assert.equal(writes,2);
  assert.ok((await get('/v1/diagnostics/alerts')).json().alerts.includes('OPS_RECONCILIATION_REQUIRED'));
  const reconcile='/v1/ops/approvals/'+allowed['x-ops-approval-id']+'/reconcile';
  const proof={state:'succeeded',reference:'fixture-receipt'};
  assert.equal((await post(reconcile,proof)).statusCode,409);
  assert.equal((await post(reconcile,proof,review)).statusCode,200);
  assert.equal((await post(reconcile,proof,review)).statusCode,409);
  assert.ok(!(await get('/v1/diagnostics/alerts')).json().alerts.includes('OPS_RECONCILIATION_REQUIRED'));
  const revoked={...b,maxCostYuan:103};
  const previously=await approvedHeaders(app,headers,review,url,revoked);
  await db.query(`INSERT INTO account_plugin_entitlements(account_id,plugin_id,unlocked,source)
    SELECT account_id,'operations',false,'admin' FROM memberships WHERE workspace_id=$1 AND role='admin'
    ON CONFLICT(account_id,plugin_id) DO UPDATE SET unlocked=false`,[workspaces[0].id]);
  assert.equal((await post(url,revoked,previously)).statusCode,409);
  await db.query("UPDATE account_plugin_entitlements SET unlocked=true WHERE plugin_id='operations'");
  await db.query("UPDATE memberships SET role='member' WHERE role='admin' AND workspace_id=$1",[workspaces[0].id]);
  assert.equal((await post(url,revoked,previously)).statusCode,409);
  assert.equal(writes,2);
  const audit=await row(db,"SELECT count(*)::int AS n FROM merchant_events WHERE workspace_id=$1 AND action='ops.approval.running'",[workspaces[0].id]);
  assert.equal(audit.n,2);
  for(const [action,data] of [
    ['ads/create',{goodsId:'g',maxCostYuan:12,targetRoi:1.2}],
    ['ads/update-bid',{items:[{adId:'a',targetRoi:1.1}]}],
    ['ads/update-status',{adIds:['a'],running:true}],
    ['enroll/execute',{activityId:'act',goodsIds:['g'],priceMap:{g:120}}],
  ]) {
    const proposal=await post('/v1/ops/'+action,{shopId:shop.id,...data});
    assert.equal(proposal.json().error.code,'OPS_APPROVAL_REQUIRED',proposal.body);
  }
});

test('worker lanes drain independently and never fall back to the shared database',async()=>{
  const calls=[],events=[];
  let started,release;
  const ready=new Promise(resolve=>{started=resolve;});
  const block=new Promise(resolve=>{release=resolve;});
  const stop=startEnterpriseWorkers([{db:'control',resolveDatabase:async()=>{throw Error('PRIVATE');}},
    {db:'control',resolveDatabase:async()=>null},{db:'control',resolveDatabase:async()=>'tenant',identityDb:'control'}],
    {warn:(...event)=>events.push(event)},{
    video:async ({db})=>{calls.push('video:'+db);await block;},
    operations:async ({db})=>{calls.push('ops:'+db);started();},
  });
  await Promise.race([ready,sleep(1500,null,{ref:false})]);
  release();
  await stop();
  assert.deepEqual(calls.sort(),['ops:tenant','video:tenant']);
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE/);
});
