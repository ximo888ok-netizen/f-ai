import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, row } from '../src/db.js';
import { installModels } from '../src/models.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { provisionCredits } from '../src/wallet.js';
import { credentialFixture } from '../test-support/merchant-credential-fixture.js';
import { dedicatedRestoreFixture } from '../test-support/credential-restore-fixture.js';

test('upgrading existing encrypted model rows starts at version one and preserves unknown registration dates',async t => {
  const db=new PGlite();
  t.after(()=>db.close());
  await db.exec('CREATE TABLE workspaces(id uuid PRIMARY KEY); CREATE TABLE tasks(workspace_id uuid,provider_id text,state text);');
  const migration=name=>readFile(new URL('../migrations/'+name,import.meta.url),'utf8');
  await db.exec(await migration('033_merchant_models.sql'));
  const workspace=randomUUID();
  await db.query('INSERT INTO workspaces VALUES ($1)',[workspace]);
  const add=id=>db.query(`INSERT INTO merchant_models(workspace_id,id,name,protocol,model,base_url,stream_text,check_models,sealed_key)
    VALUES ($1,$2,'fixture','chat-completions','upstream','https://example.test/v1',false,false,'legacy-envelope')`,[workspace,id]);
  await add('legacy');
  await db.exec(await migration('042_merchant_model_credentials.sql'));
  const fields='SELECT credential_revision,credentials_updated_at,sealed_key FROM merchant_models WHERE id=$1';
  assert.deepEqual(await row(db,fields,['legacy']),{credential_revision:1,credentials_updated_at:null,sealed_key:'legacy-envelope'});
  await add('current');
  const current=await row(db,fields,['current']);
  assert.equal(current.credential_revision,1);
  assert.ok(Number.isFinite(Date.parse(current.credentials_updated_at)));
});

test('owner rotates only disabled tenant credentials, invalidates probes and recovers exact versions after restore', async t => {
  const f = await credentialFixture(t);
  const {owner,create,rotate,directory,send,toggle,db,keys} = f;
  await create();
  assert.equal((await rotate('chat',1,1,409)).error.code,'MODEL_DISABLE_REQUIRED');
  installModels(f.providers,[{id:'deploy',model:'platform',protocol:'chat-completions',baseUrl:'http://localhost/v1'}]);
  const deployment = await directory('deploy');
  assert.equal(deployment.credentialRevision,null);
  assert.equal(deployment.credentialsUpdatedAt,null);
  await rotate('deploy',1,1,404);
  const other = await f.signup();
  await rotate('chat',1,1,404,other.headers);
  for (const role of ['member','admin']) {
    const user = await f.signup('personal');
    const invite = await send('POST','/v1/invitations',owner.headers,{email:user.email,role},201);
    await send('POST','/v1/invitations/accept',user.headers,{token:invite.token});
    await rotate('chat',1,1,403,{...user.headers,'x-workspace-id':owner.workspace});
  }
  assert.equal((await directory()).credentialRevision,1);
  await f.probe();
  await toggle('chat',false,1);
  assert.equal((await directory()).checkState,'reachable');
  const before = await row(db,'SELECT sealed_key FROM merchant_models WHERE workspace_id=$1 AND id=$2',[owner.workspace,'chat']);
  const correctKey = process.env.FAI_MERCHANT_MODEL_KEY;
  process.env.FAI_MERCHANT_MODEL_KEY = Buffer.alloc(32,17).toString('base64');
  try { await rotate('chat',1,1,503); } finally { process.env.FAI_MERCHANT_MODEL_KEY = correctKey; }
  await db.query("ALTER TABLE merchant_events ADD CONSTRAINT reject_rotation CHECK (action != 'model.credentials-rotated')");
  await rotate('chat',1,1,500);
  assert.equal((await directory()).credentialRevision,1);
  assert.equal((await directory()).checkState,'reachable');
  assert.deepEqual(await row(db,'SELECT sealed_key FROM merchant_models WHERE workspace_id=$1 AND id=$2',[owner.workspace,'chat']),before);
  await db.query('ALTER TABLE merchant_events DROP CONSTRAINT reject_rotation');
  const change = await rotate('chat',1,1);
  assert.deepEqual(Object.keys(change).sort(),['id','revision','updatedAt']);
  assert.equal(change.id,'chat');
  assert.equal(change.revision,2);
  assert.ok(Number.isFinite(Date.parse(change.updatedAt)));
  const rotated = await directory();
  assert.equal(rotated.enabled,false);
  assert.equal(rotated.credentialRevision,2);
  assert.equal(rotated.credentialsUpdatedAt,change.updatedAt);
  assert.equal(rotated.checkState,'unverified');
  assert.equal(rotated.checkedAt,null);
  assert.equal(rotated.canEnable,false);
  assert.equal((await rotate('chat',2,1,409)).error.code,'MODEL_CREDENTIAL_CHANGED');
  assert.equal((await toggle('chat',true,rotated.revision,409)).error.code,'CONNECTION_CHECK_REQUIRED');
  const saved = await row(db,'SELECT sealed_key FROM merchant_models WHERE workspace_id=$1 AND id=$2',[owner.workspace,'chat']);
  assert.notEqual(saved.sealed_key,before.sealed_key);
  assert.ok(keys.every(key=>!saved.sealed_key.includes(key)));
  const history = (await send('GET','/v1/merchant/audit-events',owner.headers)).items.filter(e=>e.action==='model.credentials-rotated');
  assert.equal(history.length,1);
  assert.equal(history[0].targetId,'model:chat');
  assert.deepEqual(history[0].detail,{revision:2});
  assert.ok(!JSON.stringify([history,change,rotated]).includes(saved.sealed_key));
  const {db:dedicated,restore} = await dedicatedRestoreFixture(t);
  await migrate(dedicated);
  f.dedicatedDatabases.set('rotated',dedicated);
  await cutoverWorkspace(db,dedicated,owner.workspace,'rotated');
  await f.restart();
  assert.deepEqual(await directory(),rotated);
  f.dedicatedDatabases.set('rotated',await restore());
  await f.restart();
  assert.deepEqual(await directory(),rotated);
  await f.probe();
  await toggle('chat',true,(await directory()).revision);
  assert.deepEqual(f.calls.map(call=>call.credential),[0,1]);
  assert.ok(keys.every(key=>!f.logs.join('').includes(key)));
  assert.ok(!f.logs.join('').includes(saved.sealed_key));
});

test('queued tasks protect all three voice models and a running provider job protects its own key', async t => {
  const f = await credentialFixture(t);
  const {owner,send,db,create,rotate,toggle,directory} = f;
  await provisionCredits(db,owner.workspace,owner.account,50,'voice-fixture');
  await create('asr','openai-transcription',false);
  await create('chat','chat-completions',false);
  await create('tts','openai-speech',false);
  const audio = await send('POST','/v1/assets',owner.headers,{name:'test.mp3',mediaType:'audio/mpeg',source:'test',purpose:'test',
    dataBase64:Buffer.from('49443304000000000000','hex').toString('base64')},201);
  const turn = await send('POST','/v1/tasks',owner.headers,{capabilityId:'model.voice-turn',mode:'chat',idempotencyKey:randomUUID(),
    parameters:{assetIds:[audio.id],transcriptionModelId:'asr',chatModelId:'chat',speechModelId:'tts',voice:'alloy'}},202);
  const ordinary = await send('POST','/v1/tasks',owner.headers,{capabilityId:'model.chat',mode:'chat',idempotencyKey:randomUUID(),
    modelId:'chat',parameters:{messages:[{role:'user',content:'test'}]}},202);
  for (const id of ['asr','chat','tts']) {
    await toggle(id,false,0);
    assert.equal((await rotate(id,2,1,409)).error.code,'MODEL_IN_USE');
  }
  await send('POST','/v1/tasks/'+turn.id+'/cancel',owner.headers);
  await db.query("UPDATE tasks SET state='running', provider_job_id='upstream-id' WHERE id=$1",[ordinary.id]);
  assert.equal((await rotate('chat',2,1,409)).error.code,'MODEL_IN_USE');
  for (const id of ['asr','tts']) {
    await rotate(id,2,1);
    const state = await directory(id);
    assert.equal(state.canCheck,false);
    assert.equal(state.canEnable,true);
    assert.equal(state.checkState,'unverified');
    await toggle(id,true,state.revision);
  }
});
