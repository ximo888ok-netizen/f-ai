import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { holdAfter, confirmContender } from '../test-support/merchant-race.js';
import { row, rows } from '../src/db.js';
import { dispatchSchedule } from '../src/schedules.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';
import { credentialFixture } from '../test-support/merchant-credential-fixture.js';

test('a delayed probe and concurrent enable cannot validate the credential they previously observed', {timeout:120000}, async t => {
  const f = await credentialFixture(t);
  await f.create();
  await f.toggle('chat',false,0);
  const arrived=Promise.withResolvers(), release=Promise.withResolvers();
  f.onProbe(async () => { arrived.resolve(); await release.promise; });
  const checking=f.probe(409);
  await arrived.promise;
  try { await f.rotate('chat',1,1); } finally { release.resolve(); }
  assert.equal((await checking).error.code,'CONNECTION_CHANGED');
  assert.equal((await f.directory()).checkState,'unverified');
  f.onProbe(undefined);
  await f.probe();
  const eligible=await f.directory();
  assert.equal(eligible.canEnable,true);
  const hold=holdAfter(f.db,/UPDATE merchant_models SET/i);
  const rotating=f.rotate('chat',2,2);
  const pid=await hold.entered;
  const enabling=f.toggle('chat',true,eligible.revision,409);
  try { await confirmContender(f.db,pid); } finally { hold.release(); }
  await rotating;
  assert.equal((await enabling).error.code,'CONNECTION_CHANGED');
  const disabled=await f.directory();
  assert.equal(disabled.enabled,false);
  assert.equal(disabled.canEnable,false);
  assert.equal((await f.toggle('chat',true,disabled.revision,409)).error.code,'CONNECTION_CHECK_REQUIRED');
  await f.probe();
  await f.toggle('chat',true,(await f.directory()).revision);
  assert.equal((await f.rotate('chat',3,3,409)).error.code,'MODEL_DISABLE_REQUIRED');
  assert.deepEqual(f.calls.map(v=>v.credential),[0,1,2]);
});

test('task acceptance and scheduled dispatch exclude rotations until the accepted execution is settled once', {timeout:120000}, async t => {
  const f = await credentialFixture(t);
  const {owner,db,send,directory,toggle,rotate} = f;
  const job={db,providers:f.providers,shops:new Map()};
  await f.create('chat','chat-completions',false);
  await provisionCredits(db,owner.workspace,owner.account,50,'race-fixture');
  for (const scheduled of [false,true]) {
    const key=randomUUID();
    const body={capabilityId:'model.chat',mode:'chat',parameters:{messages:[{role:'user',content:'test'}]},idempotencyKey:key};
    const before=await directory();
    let schedule;
    if (scheduled) {
      schedule=await send('POST','/v1/schedules',owner.headers,{...body,modelId:'chat',runAt:new Date(Date.now()+60000).toISOString()},201);
      await db.query("UPDATE schedules SET run_at=now()-interval '1 minute' WHERE id=$1",[schedule.id]);
    }
    const hold=holdAfter(db,/INSERT INTO tasks /i);
    const accepting=scheduled ? dispatchSchedule(job) : send('POST','/v1/tasks',owner.headers,body,202);
    const pid=await hold.entered;
    const disabling=toggle('chat',false,before.revision);
    try { await confirmContender(db,pid); } finally { hold.release(); }
    const result=await accepting;
    await disabling;
    const taskId=scheduled ? (await row(db,'SELECT task_id FROM schedules WHERE id=$1',[schedule.id])).task_id : result.id;
    assert.equal((await rotate('chat',1,before.credentialRevision,409)).error.code,'MODEL_IN_USE');
    if (!scheduled) assert.equal((await send('POST','/v1/tasks',owner.headers,body)).id,taskId);
    await toggle('chat',true,(await directory()).revision);
    await Promise.all([workOnce(job),workOnce(job)]);
    assert.equal((await send('GET','/v1/tasks/'+taskId,owner.headers)).state,'succeeded');
    const ledger=await rows(db,'SELECT operation FROM ledger WHERE reference=$1 ORDER BY operation',[taskId]);
    assert.deepEqual(ledger.map(r=>r.operation),['reserve','settle']);
    await toggle('chat',false,(await directory()).revision);
    await rotate('chat',scheduled ? 2 : 1,before.credentialRevision);
    await toggle('chat',true,(await directory()).revision);
  }
  assert.deepEqual(f.calls.map(c=>c.credential),[0,1]);
});

test('voice acceptance holds all three credentials and concurrent owners get exactly one rotation at each revision',
  {timeout:120000},async t => {
    const f=await credentialFixture(t);
    const {owner,db,create,send,rotate,toggle}=f;
    await provisionCredits(db,owner.workspace,owner.account,40,'voice-race');
    const stages=[['z-asr','openai-transcription'],['a-chat','chat-completions'],['m-tts','openai-speech']];
    for (const [id,protocol] of stages) await create(id,protocol,false);
    const asset=await send('POST','/v1/assets',owner.headers,{name:'test.mp3',mediaType:'audio/mpeg',source:'test',purpose:'test',
      dataBase64:Buffer.from('49443304000000000000','hex').toString('base64')},201);
    const hold=holdAfter(db,/INSERT INTO tasks /i);
    const accepting=send('POST','/v1/tasks',owner.headers,{capabilityId:'model.voice-turn',mode:'chat',idempotencyKey:randomUUID(),
      parameters:{assetIds:[asset.id],transcriptionModelId:'z-asr',chatModelId:'a-chat',speechModelId:'m-tts',voice:'alloy'}},202);
    const pid=await hold.entered;
    const rotating=Promise.all(stages.map(([id])=>rotate(id,1,1,409)));
    try { await confirmContender(db,pid,3); } finally { hold.release(); }
    assert.ok((await rotating).every(r=>r.error.code==='MODEL_DISABLE_REQUIRED'));
    const task=await accepting;
    for (const [id] of stages) {
      await toggle(id,false,0);
      assert.equal((await rotate(id,1,1,409)).error.code,'MODEL_IN_USE');
    }
    await send('POST','/v1/tasks/'+task.id+'/cancel',owner.headers);
    const url='/v1/merchant/models/a-chat/credentials';
    const attempts=await Promise.all([1,2].map(key=>f.app.inject({method:'PATCH',url,headers:owner.headers,payload:{revision:1,apiKey:f.keys[key]}})));
    assert.deepEqual(attempts.map(r=>r.statusCode).sort(),[200,409]);
    assert.equal(attempts.find(r=>r.statusCode===409).json().error.code,'MODEL_CREDENTIAL_CHANGED');
    const audits=await rows(db,"SELECT detail FROM merchant_events WHERE workspace_id=$1 AND action='model.credentials-rotated'",[owner.workspace]);
    assert.deepEqual(audits,[{detail:{revision:2}}]);
    assert.deepEqual((await rows(db,'SELECT operation FROM ledger WHERE reference=$1 ORDER BY operation',[task.id])).map(r=>r.operation),['release','reserve']);
    assert.deepEqual(f.calls,[]);
  });

test('implicit model selection snapshots the current signature after acquisition, including when rotation wins the race',
  {timeout:120000},async t => {
    const f=await credentialFixture(t);
    const {db,owner,create,send,directory,toggle,rotate}=f;
    await create('chat','chat-completions',false);
    await provisionCredits(db,owner.workspace,owner.account,10,'implicit-race');
    const submit=()=>send('POST','/v1/tasks',owner.headers,{capabilityId:'model.chat',mode:'chat',idempotencyKey:randomUUID(),
      parameters:{messages:[{role:'user',content:'test'}]}},202);
    async function replace() {
      await toggle('chat',false,0);
      await rotate('chat',1,1);
      await toggle('chat',true,(await directory()).revision);
    }
    let task;
    if (process.env.FAI_TEST_DATABASE_URL) {
      // The implicit selector has read the old adapter and old enabled state. Rotation
      // commits on a different backend before selection continues with that candidate.
      const hold=holdAfter(db,/SELECT connector_id AS id FROM merchant_connections.*NOT enabled/i);
      const pending=submit();
      await hold.entered;
      try { await replace(); } finally { hold.release(); }
      task=await pending;
    } else {
      await replace();
      task=await submit();
    }
    await workOnce({db,providers:f.providers,shops:new Map()});
    const completed=await send('GET','/v1/tasks/'+task.id,owner.headers);
    assert.equal(completed.state,'succeeded',completed.errorCode);
    assert.deepEqual(f.calls.map(c=>c.credential),[1]);
    assert.deepEqual((await rows(db,'SELECT operation FROM ledger WHERE reference=$1 ORDER BY operation',[task.id])).map(r=>r.operation),['reserve','settle']);
  });
