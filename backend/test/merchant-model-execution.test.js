import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createCanvas } from '@napi-rs/canvas';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('seven tenant-owned model types reach the upstream selected by the workspace, including polling after disable', async t => {
  const db = new PGlite();
  const png = createCanvas(64,64).toBuffer('image/png').toString('base64');
  const secrets = [randomBytes(20).toString('hex'),randomBytes(20).toString('hex')];
  const visits = [];
  const service = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const path = request.url;
    const tenant = secrets.findIndex(key => request.headers.authorization === 'Bearer ' + key);
    visits.push({path,tenant,body});
    if (tenant < 0) { response.writeHead(401).end(); return; }
    if (path === '/v1/audio/speech') { response.writeHead(200,{'Content-Type':'audio/mpeg'}).end('ID3audio'); return; }
    const replies = {
      '/v1/models': {data:[{id:'chat-upstream'}]},
      '/v1/chat/completions': {choices:[{message:{content:'workspace-'+tenant}}]},
      '/v1/images/generations': {data:[{b64_json:png}]},
      '/v1/embeddings': {data:[{index:0,embedding:[1,2]}]},
      '/v1/rerank': {results:[{index:0,relevance_score:0.91}]},
      '/v1/audio/transcriptions': {text:'本机录音'},
      '/v1/contents/generations/tasks': {id:'movie-123'},
      '/v1/contents/generations/tasks/movie-123': {status:'succeeded',content:{video_url:'https://example.test/result.mp4'}},
    };
    response.writeHead(replies[path] ? 200 : 404, {'Content-Type':'application/json'}).end(JSON.stringify(replies[path] ?? {}));
  });
  await new Promise(resolve => service.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+service.address().port;
  const env = {FAI_MERCHANT_MODEL_KEY:randomBytes(32).toString('base64'),FAI_MERCHANT_MODEL_TRUSTED_ORIGINS:origin};
  const oldEnv = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  let app;
  t.after(async () => {
    for (const [key,value] of Object.entries(oldEnv)) { if (value === undefined) delete process.env[key]; else process.env[key]=value; }
    await app?.close(); await db.close();
    service.closeAllConnections(); await new Promise(resolve => service.close(resolve));
  });
  const shops = new Map();
  // Build a fresh deployment registry each time, as after an API or worker restart.
  const worker = () => workOnce({db,shops,providers:createProviders()});
  await migrate(db);
  app = await buildAuthTestApp({db,shops,providers:createProviders()});
  async function send(method,url,headers,payload,status=200) {
    const res=await app.inject({method,url,headers,payload});
    assert.equal(res.statusCode,status,method+' '+url+' returned '+res.statusCode);
    const result=res.body ? res.json() : null;
    assert.ok(secrets.every(key => !res.body.includes(key)),'public responses must exclude upstream credentials');
    return result;
  }
  async function signup(who,type) {
    return send('POST','/v1/auth/register',{},await registrationPayload(app,{type,email:who+'@example.test',
      displayName:who,password:'owner-test-password',...(type==='enterprise'?{workspaceName:who}:{})}),201);
  }
  const [one,two] = [await signup('vendor-one','enterprise'),await signup('vendor-two','enterprise')];
  const member = await signup('member-test','personal');
  const headers = (account,workspace=account.workspaces[0].id) => ({authorization:'Bearer '+account.token,'x-workspace-id':workspace});
  const ws = one.workspaces[0].id;
  const invite = await send('POST','/v1/invitations',headers(one),{email:member.account.email,role:'member'},201);
  await send('POST','/v1/invitations/accept',headers(member),{token:invite.token});
  const ordinary = headers(member,ws);
  await provisionCredits(db,ws,member.account.id,150,'member-budget');
  await provisionCredits(db,two.workspaces[0].id,two.account.id,20,'other-budget');
  const configs=[
    ['chat','chat-completions','model.chat',{messages:[{role:'user',content:'你好'}]}],
    ['picture','openai-images','image.main-image',{prompt:'白底杯子'}],
    ['vector','openai-embeddings','model.embed',{input:['杯子']}],
    ['rank','cohere-rerank','model.rerank',{query:'杯子',documents:['陶瓷']}],
    ['speak','openai-speech','model.speech',{input:'你好',voice:'alloy'}],
    ['asr','openai-transcription','model.transcribe',{}],
    ['movie','ark-video','video.compose',{prompt:'推镜'}],
  ];
  async function add(user, index, id, protocol) {
    await send('POST','/v1/merchant/models',headers(user),{id,name:'自接-'+id,model:id+'-upstream',protocol,
      baseUrl:origin+'/v1',apiKey:secrets[index],checkModels:id==='chat'},201);
  }
  for (const [id,protocol] of configs) await add(one,0,id,protocol);
  assert.equal((await send('GET','/v1/models',headers(two))).items.length,0);
  await add(two,1,'chat','chat-completions');
  assert.deepEqual(visits,[], 'creating a model does not spend credits or contact the upstream');
  await app.close();
  app=await buildAuthTestApp({db,shops,providers:createProviders()});
  const list=await send('GET','/v1/merchant/connections',headers(one));
  assert.equal(list.items.filter(c=>c.source==='merchant').length,7);
  await send('POST','/v1/merchant/connections/model/chat/check',headers(one));
  assert.equal(visits[0].path,'/v1/models');
  let audio;
  for (const [id,, capabilityId, parameters] of configs) {
    const options=await send('GET','/v1/models?capabilityId='+capabilityId,ordinary);
    assert.equal(options.items.find(m=>m.id===id)?.name,'自接-'+id);
    if (id==='asr') parameters.assetIds=[audio];
    const task=await send('POST','/v1/tasks',ordinary,{modelId:id,capabilityId,parameters,mode:'workflow',idempotencyKey:randomUUID()},202);
    assert.equal(await worker(),true);
    if (id==='movie') {
      await send('PUT','/v1/merchant/connections/model/movie',headers(one),{enabled:false,revision:0});
      assert.equal((await send('GET','/v1/models?capabilityId='+capabilityId,ordinary)).items.length,0);
      await db.query("UPDATE tasks SET lease_until=now()-interval '1 second' WHERE id=$1",[task.id]);
      assert.equal(await worker(),true);
    }
    const done=await send('GET','/v1/tasks/'+task.id,ordinary);
    assert.equal(done.state,'succeeded',id+' '+done.errorCode);
    assert.equal(done.modelId,id);
    if (id==='speak') audio=done.result.assetId;
    if (id==='chat') assert.equal(done.result.text,'workspace-0');
  }
  assert.ok(visits.every(v=>v.tenant===0));
  const other=await send('POST','/v1/tasks',headers(two),{capabilityId:'model.chat',modelId:'chat',mode:'chat',
    parameters:configs[0][3],idempotencyKey:randomUUID()},202);
  await worker();
  assert.equal((await send('GET','/v1/tasks/'+other.id,headers(two))).result.text,'workspace-1');
  assert.equal(visits.at(-1).tenant,1);
});
