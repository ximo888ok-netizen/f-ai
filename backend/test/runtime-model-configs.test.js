import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';

async function registerUser(app, email = 'owner@example.com') {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: await registrationPayload(app, { email, password: 'Password123!', displayName: 'Owner', type: 'personal' }),
  });
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  return {
    headers: { authorization: 'Bearer ' + body.token, 'x-workspace-id': body.workspaces[0].id },
    workspaceId: body.workspaces[0].id,
  };
}

test('Wan connectivity reports model activation without submitting an asynchronous video',async t=>{
  const stateDir=await mkdtemp(join(tmpdir(),'fai-wan-probe-'));
  const db=new PGlite();
  let app;
  t.after(async ()=>{
    await app?.close();
    await db.close();
    await rm(stateDir,{recursive:true,force:true});
  });
  await migrate(db);
  app=await buildAuthTestApp({db,stateDir});
  const {headers}=await registerUser(app);
  const root='/v1/settings/model-configs/wan-video-fixture';
  const key='synthetic-wan-connector-key';
  const model='wan3.0-video-prime';
  const saved=await app.inject({method:'PUT',url:root,headers,payload:{
    protocol:'wan3-video',baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',model,apiKey:key,enabled:true,
  }});
  assert.equal(saved.statusCode,200,saved.body);
  let calls=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    calls++;
    assert.equal(url.href,'https://dashscope.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis');
    assert.equal(options.method,'POST');
    assert.equal(options.headers.authorization,'Bearer '+key);
    assert.equal(options.headers['X-DashScope-Async'],undefined);
    assert.deepEqual(JSON.parse(options.body),{model,input:{}});
    return Response.json({code:'AccessDenied.Unpurchased'},{status:403});
  });
  const checked=await app.inject({method:'POST',url:root+'/test',headers,payload:{}});
  assert.equal(checked.statusCode,200,checked.body);
  assert.equal(checked.json().ok,false);
  assert.equal(checked.json().code,'VIDEO_PROVIDER_NOT_ACTIVATED');
  assert.equal(checked.json().providerCode,'AccessDenied.Unpurchased');
  assert.equal(checked.json().upstreamStatus,403);
  assert.equal(checked.body.includes(key),false);
  assert.equal(calls,1);
});

test('runtime model discovery, defaults and web search settings persist across restart', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'fai-vault-test-'));
  const db = new PGlite();
  await migrate(db);
  try {
    const providers = createProviders();
    const app = await buildAuthTestApp({ db, providers, stateDir });
    const { headers } = await registerUser(app);

    const initial = await app.inject({ method: 'GET', url: '/v1/settings/model-configs', headers });
    assert.equal(initial.statusCode, 200);
    assert.deepEqual(initial.json().readiness, { text: false, image: false, video: false, webSearch: false });

    // Save text model and verify hot-reload in /v1/models without restart
    const putText = await app.inject({
      method: 'PUT',
      url: '/v1/settings/model-configs/deepseek-chat',
      headers,
      payload: {
        protocol: 'chat-completions',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        apiKey: 'sk-secret-value-9876',
        apiKeyHeader: 'api-key',
        streamText: true,
        toolCalls: false,
        vision: true,
        contextChars: 32000,
        reasoning: 'chat-completions-flag',
        reasoningFlag: 'enable_thinking',
        enabled: true,
      },
    });
    assert.equal(putText.statusCode, 200, putText.body);
    const textBody = putText.json();
    assert.equal(textBody.item.hasKey, true);
    assert.equal(textBody.item.keyHint, 'sk-****9876');
    assert.equal(textBody.item.reasoningFlag, 'enable_thinking');
    assert.equal(textBody.item.apiKeyHeader, 'api-key');
    assert.equal(textBody.item.contextChars, 32000);
    assert.equal(textBody.readiness.text, true);
    assert.equal(putText.body.includes('sk-secret-value-9876'), false);

    const models = await app.inject({ method: 'GET', url: '/v1/models', headers });
    assert.equal(models.statusCode, 200);
    const schema = app.swagger().paths['/v1/models'].get.responses['200'].content['application/json'].schema;
    const budgetSchema = schema.properties.items.items.properties.contextChars;
    assert.deepEqual([budgetSchema.type, budgetSchema.minimum, budgetSchema.maximum], ['integer', 4000, 48000]);
    const modelOptions = directory => {
      const { streamText, toolCalls, vision, reasoning, contextChars } = directory.items.find(model => model.id === 'deepseek-chat');
      return { streamText, toolCalls, vision, reasoning, contextChars };
    };
    const expectedOptions = { streamText: true, toolCalls: false, vision: true, reasoning: 'chat-completions-flag', contextChars: 32000 };
    assert.deepEqual(modelOptions(models.json()), expectedOptions);
    const editBody = { protocol: 'chat-completions', baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat', streamText: true };
    const editText = (target, options = {}) => target.inject({ method: 'PUT',
      url: '/v1/settings/model-configs/deepseek-chat', headers, payload: { ...editBody, ...options } });
    const edited = await editText(app);
    assert.equal(edited.statusCode, 200, edited.body);
    assert.equal(edited.json().item.apiKeyHeader, 'api-key');
    assert.equal(edited.json().item.contextChars, 32000);
    const signature = providers.get('model:deepseek-chat').signature;
    const changedBudget = await editText(app, { contextChars: 48000 });
    assert.equal(changedBudget.statusCode, 200, changedBudget.body);
    assert.equal(changedBudget.json().item.contextChars, 48000);
    assert.equal(providers.get('model:deepseek-chat').signature, signature);
    assert.equal((await editText(app, { contextChars: 3999 })).statusCode, 400);
    expectedOptions.contextChars = 48000;

    const supplierKey = 'sk-synthetic-catalog-1234';
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url.origin, 'https://dashscope.aliyuncs.com');
      assert.equal(url.pathname, '/api/v1/models');
      assert.equal(options.headers.authorization, 'Bearer ' + supplierKey);
      return Response.json({ output:{total:4,models:[
        {model:'qwen-plus',capabilities:['TG']},
        {model:'qwen-image-3.0-pro',capabilities:['IG']},
        {model:'wan3.0-video',capabilities:['VG']},
        {model:'unknown-image',capabilities:['IG']},
      ]} });
    });
    const discovery = await app.inject({
      method:'POST',url:'/v1/settings/model-configs/discover',headers,
      payload:{baseUrl:'https://dashscope.aliyuncs.com/compatible-mode/v1',apiKey:supplierKey},
    });
    assert.equal(discovery.statusCode,200,discovery.body);
    assert.deepEqual(discovery.json().byKind,{text:1,image:1,video:1});
    assert.equal(discovery.json().unsupported,1);
    assert.equal(discovery.body.includes(supplierKey),false);
    const imported = (await app.inject({method:'GET',url:'/v1/models',headers})).json().items.filter(m => m.id.startsWith('auto-'));
    assert.equal(imported.find(m => m.kind === 'text').contextChars, 24000);
    assert.equal(imported.find(m => m.kind === 'image').contextChars, undefined);
    const defaults = Object.fromEntries(imported.map(m => [m.kind,m.id]));
    const savedDefaults = await app.inject({method:'PUT',url:'/v1/settings/model-defaults',headers,payload:defaults});
    assert.equal(savedDefaults.statusCode,200,savedDefaults.body);

    // Save Exa web search key and verify /v1/search/web becomes available immediately
    const putSearch = await app.inject({
      method: 'PUT',
      url: '/v1/settings/model-configs/exa-web-search',
      headers,
      payload: {
        protocol: 'exa-search',
        baseUrl: 'https://api.exa.ai',
        model: 'exa',
        apiKey: 'exa-live-key-4321',
        enabled: true,
      },
    });
    assert.equal(putSearch.statusCode, 200, putSearch.body);
    assert.equal(putSearch.json().readiness.webSearch, true);

    const searchStatus = await app.inject({ method: 'GET', url: '/v1/search/web', headers });
    assert.equal(searchStatus.statusCode, 200);
    assert.equal(searchStatus.json().available, true);

    await app.close();

    // Simulate desktop restart with fresh providers Map + same db & stateDir
    const providers2 = createProviders();
    const app2 = await buildAuthTestApp({ db, providers: providers2, stateDir });
    const afterRestart = await app2.inject({ method: 'GET', url: '/v1/settings/model-configs', headers });
    assert.equal(afterRestart.statusCode, 200);
    assert.equal(afterRestart.json().readiness.text, true);
    assert.equal(afterRestart.json().readiness.webSearch, true);
    const preferred = (await app2.inject({method:'GET',url:'/v1/models',headers})).json().items.filter(item => item.preferred);
    assert.deepEqual(Object.fromEntries(preferred.map(m => [m.kind,m.id])),defaults);

    // Delete config and verify immediate unload
    const reloadedModels = await app2.inject({ method: 'GET', url: '/v1/models', headers });
    assert.deepEqual(modelOptions(reloadedModels.json()), expectedOptions);
    const cleared = await editText(app2, { apiKeyHeader: '' });
    assert.equal(cleared.statusCode, 200, cleared.body);
    assert.equal(cleared.json().item.apiKeyHeader, null);
    assert.equal((await editText(app2, { apiKeyHeader: 'api-key' })).statusCode, 200);
    const switched = await editText(app2, { protocol: 'responses' });
    assert.equal(switched.statusCode, 200, switched.body);
    assert.equal(switched.json().item.apiKeyHeader, null);
    assert.equal(switched.json().item.contextChars, 48000);
    const del = await app2.inject({ method: 'DELETE', url: '/v1/settings/model-configs/deepseek-chat', headers });
    assert.equal(del.statusCode, 204);
    const modelsAfterDel = await app2.inject({ method: 'GET', url: '/v1/models', headers });
    assert.equal(modelsAfterDel.json().items.some(m => m.id === 'deepseek-chat'), false);

    await app2.close();
  } finally {
    await db.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
