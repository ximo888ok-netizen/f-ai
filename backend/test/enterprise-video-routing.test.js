import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { migrate, postgres, row } from '../src/db.js';
import { createProviders, ProviderError } from '../src/providers.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';

test('video creation never switches package after a lost receipt, and approved fallback polls its original route',async t=>{
  const db = process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  t.after(()=>db.close());
  await migrate(db);
  const calls = [];
  let primaryStatus = 503;
  const upstream = createServer((req,res)=>{
    calls.push(req.method+' '+req.url);
    req.resume();
    res.setHeader('content-type','application/json');
    if (req.method==='POST' && req.url==='/primary/text_to_video') {
      res.statusCode = primaryStatus;
      return res.end('{}');
    }
    if (req.method==='POST' && req.url==='/secondary/text_to_video') return res.end('{"id":"accepted-2"}');
    if (req.method==='GET' && req.url==='/secondary/tasks/accepted-2') {
      return res.end('{"status":"SUCCEEDED","output":["https://media.example.test/synthetic.mp4"]}');
    }
    res.writeHead(404).end('{}');
  });
  upstream.listen(0,'127.0.0.1');
  await once(upstream,'listening');
  t.after(()=>new Promise(resolve=>upstream.close(resolve)));
  const base = 'http://127.0.0.1:'+upstream.address().port+'/';
  await db.query(`INSERT INTO cloud_api_packages(id,name,base_url,priority) VALUES
    ('test-a','Primary',$1,1),('test-b','Secondary',$2,2)`,[base+'primary/',base+'secondary/']);
  await db.query(`INSERT INTO cloud_model_registry(id,label,protocol,model,base_url,credit_cost,package_ids)
    VALUES ('test-video','Test video','runway-video','fixture',$1,5,'["test-a","test-b"]')`,[base+'primary/']);
  const providers = createProviders();
  const app = await buildAuthTestApp({db,providers});
  t.after(()=>app.close());
  const registration = await app.inject({method:'POST',url:'/v1/auth/register',payload:await registrationPayload(app,{
    email:randomUUID()+'@example.test',password:'synthetic-video-routing-123',type:'personal',displayName:'Routing',
  })});
  assert.equal(registration.statusCode,201,registration.body);
  const session = registration.json();
  const workspace = session.workspaces[0].id, account = session.account.id;
  const headers = {authorization:'Bearer '+session.token,'x-workspace-id':workspace};
  await provisionCredits(db,workspace,account,300,'routing-'+randomUUID());
  const wallet = () => row(db,'SELECT balance,reserved FROM wallets WHERE workspace_id=$1 AND account_id=$2',[workspace,account]);
  const initial = await wallet();
  const tick = () => workOnce({db,providers,shops:new Map()});
  const current = id => row(db,`SELECT state,error_code,provider_job_id,provider_poll_snapshot FROM tasks WHERE id=$1`,[id]);
  const allow = aliases => db.query(`INSERT INTO account_cloud_policies(account_id,allowed_models) VALUES ($1,$2)
    ON CONFLICT (account_id) DO UPDATE SET allowed_models=excluded.allowed_models`,[account,JSON.stringify(aliases)]);
  const choices = async () => (await app.inject({url:'/v1/models?capabilityId=video.compose',headers})).json().items.map(m=>m.id);
  const submit = async (expected=202,idempotencyKey=randomUUID()) => {
    const response = await app.inject({method:'POST',url:'/v1/tasks',headers,payload:{
      idempotencyKey,capabilityId:'video.compose',mode:'chat',parameters:{prompt:'合成杯子镜头'},
    }});
    assert.equal(response.statusCode,expected,response.body);
    return response.json().id;
  };
  const poll = async id=>{
    await db.query("UPDATE tasks SET lease_until=now() WHERE id=$1",[id]);
    await tick();
  };
  await allow(['test-video']);
  assert.deepEqual(await choices(),['test-video']);
  const withdrawn = await submit();
  await allow(['different-model']);
  assert.deepEqual(await choices(),[]);
  await submit(503);
  await tick();
  assert.equal((await current(withdrawn)).state,'failed');
  assert.deepEqual(calls,[]);
  await allow(['test-video']);

  // 5xx and a successful HTTP response missing its job receipt both have an
  // uncertain outcome. Neither can be submitted to the next paid package.
  for (primaryStatus of [503,200]) {
    const key = randomUUID();
    const id = await submit(202,key);
    await tick();
    assert.equal((await current(id)).error_code,'PROVIDER_OUTCOME_UNKNOWN');
    assert.equal(await submit(200,key),id);
    assert.equal((await app.inject({method:'POST',url:'/v1/tasks/'+id+'/regenerate',headers,
      payload:{idempotencyKey:randomUUID()}})).statusCode,409);
    assert.equal(await tick(),false);
  }
  assert.deepEqual(calls,['POST /primary/text_to_video','POST /primary/text_to_video']);
  assert.deepEqual(await wallet(),initial);

  // A definite 403 permits the fallback. Historic jobs without a snapshot
  // must use the secondary too, never the current primary.
  primaryStatus = 403;
  for (const historic of [true,false]) {
    calls.length = 0;
    const id = await submit();
    await tick();
    assert.equal((await current(id)).state,'queued');
    await tick();
    const accepted = await current(id);
    assert.equal(accepted.provider_job_id,'accepted-2');
    assert.ok(accepted.provider_poll_snapshot);
    assert.ok(!accepted.provider_poll_snapshot.includes(base));
    if (historic) {
      await db.query('UPDATE tasks SET provider_poll_snapshot=NULL WHERE id=$1',[id]);
      await db.query("UPDATE cloud_api_packages SET enabled=false WHERE id='test-b'");
      await poll(id);
      assert.equal((await current(id)).error_code,'MODEL_JOB_CONFIGURATION_UNAVAILABLE');
      assert.equal(calls.length,2);
      await db.query("UPDATE cloud_api_packages SET enabled=true WHERE id='test-b'");
    } else {
      await db.query("UPDATE cloud_api_packages SET base_url=$1 WHERE id='test-b'",[base+'new-route/']);
      await allow(['different-model']);
    }
    await poll(id);
    assert.equal((await current(id)).state,'succeeded');
    assert.deepEqual(calls,['POST /primary/text_to_video','POST /secondary/text_to_video','GET /secondary/tasks/accepted-2']);
  }
  assert.deepEqual(await wallet(),{balance:initial.balance-10,reserved:0});

  await t.test('custom adapters cannot opt into a second paid submission after an uncertain receipt', async () => {
    const baseline = await wallet();
    await allow(['receipt-check']);
    const cases = [
      { signature: 'signed-video', run: () => { throw new ProviderError('PROVIDER_REJECTED', true, 503); } },
      { nonRepeatable: true, run: () => { throw new ProviderError('PROVIDER_UNREACHABLE', true); } },
      { nonRepeatable: true, run: () => ({ status: 'accepted' }) },
      { nonRepeatable: true, run: () => ({ type: 'video', url: '  ' }) },
    ];
    for (const { run, ...flags } of cases) {
      let submissions = 0;
      providers.set('model:receipt-check', {
        ...flags, info: {id:'receipt-check',kind:'video',capabilities:['video.compose']},
        supports: c => c.id === 'video.compose', run: async () => { submissions++; return run(); },
      });
      const id = await submit();
      await tick();
      const record = await current(id);
      assert.equal(record.state, 'failed');
      assert.equal(record.error_code, 'PROVIDER_OUTCOME_UNKNOWN');
      assert.equal(record.provider_job_id, null);
      assert.equal(await tick(), false);
      assert.equal(submissions, 1);
      assert.deepEqual(await wallet(), baseline);
    }
  });

  await t.test('a route entering preparation while the provider runs fences the old database before settlement', async () => {
    await allow(['receipt-check']);
    let calls = 0;
    providers.set('model:receipt-check', {
      nonRepeatable: true, info: {id:'receipt-check',kind:'video',capabilities:['video.compose']},
      supports: c => c.id === 'video.compose',
      async run() {
        calls++;
        await db.query(`INSERT INTO workspace_database_routes(workspace_id,database_key,binding_id,state)
          VALUES ($1,'in-flight',$2,'preparing')`, [workspace,randomUUID()]);
        return {type:'video',url:'https://media.example.test/accepted.mp4'};
      },
    });
    const id = await submit();
    const held = await wallet();
    assert.equal(await tick(),true);
    assert.equal(calls,1);
    assert.equal((await current(id)).state,'running');
    assert.deepEqual(await wallet(),held);
    assert.equal(await tick(),false);
  });
});
