import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { installModels } from '../src/models.js';
import { createProviders } from '../src/providers.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

const customers = '/v1/platform/customers';

test('the platform directory reads customer workspaces through their assigned databases', async t => {
  const db = new PGlite();
  const dedicated = new PGlite();
  const dedicatedDatabases = new Map([['fixture', dedicated]]);
  const providers = createProviders({url:'https://private-gateway.example.test/',token:'fixture-only',
    capabilities:['image.main-image']});
  installModels(providers, [{ id:'configured-text', protocol:'chat-completions',
    model:'private-upstream-model', baseUrl:'http://127.0.0.1:43221/v1/' }]);
  let app;
  t.after(async () => { await app?.close(); await db.close(); await dedicated.close(); });
  await Promise.all([migrate(db), migrate(dedicated)]);
  app = await buildAuthTestApp({ db, dedicatedDatabases, providers, platformOperatorIds:new Set() });

  async function register(type, name, day) {
    const payload = await registrationPayload(app, { type, email:randomUUID()+'@example.test',
      password:'platform-directory-fixture', displayName:name, ...(type==='enterprise' ? {workspaceName:name} : {}) });
    const response = await app.inject({ method:'POST', url:'/v1/auth/register', payload });
    assert.equal(response.statusCode, 201, response.body);
    const session = response.json();
    const workspaceId = session.workspaces[0].id;
    await db.query('UPDATE workspaces SET created_at=$2 WHERE id=$1', [workspaceId, `2026-01-0${day}T00:00:00.000Z`]);
    return { ...session, workspaceId };
  }

  const operator = await register('personal', 'Internal Operator', 1);
  const enterprise = await register('enterprise', '100% Mercantile', 4);
  const another = await register('enterprise', 'Mercantile Outlet', 3);
  const agent = await register('agent', 'Partner Agency', 2);
  await db.query(`INSERT INTO memberships(workspace_id,account_id,role) VALUES($1,$2,'member')`,
    [another.workspaceId, agent.account.id]);
  await app.close();
  const realtimeVoice = new Map([[enterprise.workspaceId,{model:'configured-realtime'}]]);
  app = await buildAuthTestApp({ db, dedicatedDatabases, providers, realtimeVoice, platformOperatorIds:new Set([operator.account.id]) });
  const enterpriseDetail = `${customers}/${enterprise.workspaceId}`;

  async function get(url, session = operator, expected = 200, workspaceId) {
    const response = await app.inject({ url, headers:{
      ...(session ? {authorization:'Bearer '+session.token} : {}),
      ...(workspaceId ? {'x-workspace-id':workspaceId} : {}),
    } });
    assert.equal(response.statusCode, expected, response.body);
    return response.json();
  }

  await t.test('requires a signed-in platform operator across all three routes', async () => {
    for (const url of ['/v1/platform/overview', customers, enterpriseDetail]) {
      assert.equal((await get(url, null, 401)).error.code, 'UNAUTHENTICATED');
      assert.equal((await get(url, enterprise, 403, enterprise.workspaceId)).error.code, 'PLATFORM_OPERATOR_REQUIRED');
      assert.equal((await get(url, agent, 403, another.workspaceId)).error.code, 'PLATFORM_OPERATOR_REQUIRED');
    }
  });

  await db.query(`INSERT INTO memberships(workspace_id,account_id,role,state) VALUES($1,$2,'member','suspended')`,
    [enterprise.workspaceId, agent.account.id]);
  await db.query('INSERT INTO wallets(workspace_id,account_id) VALUES($1,$2)', [enterprise.workspaceId, agent.account.id]);
  await cutoverWorkspace(db, dedicated, enterprise.workspaceId, 'fixture');

  await t.test('counts the control directory without double-counting dedicated identity copies', async () => {
    assert.deepEqual(await get('/v1/platform/overview'), {
      accounts:4, workspaces:4, enterprises:2, personal:1, agents:1, dedicated:1,
    });
  });

  await t.test('filters and pages real enterprise, personal and agent workspaces', async () => {
    const first = await get(`${customers}?kind=enterprise&query=mErCaNtIlE&limit=1`);
    assert.deepEqual(first, { items:[{
      id:enterprise.workspaceId, name:'100% Mercantile', kind:'enterprise',
      createdAt:'2026-01-04T00:00:00.000Z', storage:'dedicated',
    }], hasMore:true });
    const second = await get(`${customers}?kind=enterprise&query=Mercantile&limit=1&offset=1`);
    assert.deepEqual(second, { items:[{
      id:another.workspaceId, name:'Mercantile Outlet', kind:'enterprise',
      createdAt:'2026-01-03T00:00:00.000Z', storage:'shared',
    }], hasMore:false });
    const all = await get(customers);
    assert.deepEqual(all.items.map(item=>item.kind), ['enterprise','enterprise','agent','personal']);
    assert.equal((await get(`${customers}?query=%25`)).items.length, 1);
    assert.equal((await get(`${customers}?query=${operator.workspaceId.toUpperCase()}`)).items[0].id, operator.workspaceId);
    assert.deepEqual(await get(`${customers}?query=${encodeURIComponent(enterprise.account.email)}`), {items:[],hasMore:false});
    await get(`${customers}?limit=101`, operator, 400);
    await get(`${customers}/${randomUUID()}`, operator, 404);
  });

  await t.test('reads effective dedicated wallet, feature and sanitized model summaries', async () => {
    await dedicated.query('UPDATE wallets SET balance=125,reserved=17 WHERE workspace_id=$1 AND account_id=$2',
      [enterprise.workspaceId, enterprise.account.id]);
    await dedicated.query('UPDATE wallets SET balance=75,reserved=2 WHERE workspace_id=$1 AND account_id=$2',
      [enterprise.workspaceId, agent.account.id]);
    await dedicated.query(`INSERT INTO plugin_settings(workspace_id,plugin_id,enabled,release_mode,release_version,platform_disabled,platform_revision)
      VALUES($1,'image',true,'trial','preview-2',true,4)`, [enterprise.workspaceId]);
    await dedicated.query(`INSERT INTO merchant_plugin_members(workspace_id,plugin_id,account_id) VALUES($1,'image',$2)`,
      [enterprise.workspaceId, enterprise.account.id]);
    await dedicated.query(`INSERT INTO merchant_connections(workspace_id,kind,connector_id,enabled)
      VALUES($1,'model','configured-text',false)`, [enterprise.workspaceId]);
    await dedicated.query(`INSERT INTO merchant_models(workspace_id,id,name,protocol,model,base_url,stream_text,check_models,sealed_key)
      VALUES($1,'merchant-image','Merchant Image','openai-images','private-upstream-model','https://private.example.test/',false,false,'fixture-sealed-key')`,
    [enterprise.workspaceId]);

    const detail = await get(enterpriseDetail);
    assert.deepEqual(detail.database, {mode:'dedicated',state:'ready'});
    assert.deepEqual(detail.members, {active:1,suspended:1});
    assert.deepEqual(detail.wallet, {balance:'200',reserved:'19',available:'181'});
    assert.deepEqual(detail.features.find(item=>item.id==='image'), {id:'image',name:'商品图片',enabled:false,
      revision:4,mode:'trial',version:'preview-2',trialCount:1,platformDisabled:true,localEnabled:true});
    assert.deepEqual(detail.features.find(item=>item.id==='video'), {id:'video',name:'商品视频',enabled:true,
      revision:0,mode:'all',version:'builtin',trialCount:0,platformDisabled:false,localEnabled:true});
    assert.deepEqual(detail.models, [
      {id:'configured-text',name:'configured-text',kind:'text',enabled:false},
      {id:'gateway',name:'工作区网关',kind:'gateway',enabled:true},
      {id:'merchant-image',name:'Merchant Image',kind:'image',enabled:false},
      {id:'realtime-voice',name:'configured-realtime',kind:'realtime',enabled:true},
    ]);
    assert.doesNotMatch(JSON.stringify(detail), /@example\.test|private-upstream-model|private\.example\.test|fixture-sealed-key|127\.0\.0\.1/);

    const shared = await get(`${customers}/${another.workspaceId}`);
    assert.deepEqual(shared.database, {mode:'shared',state:'ready'});
    assert.deepEqual(shared.wallet, {balance:'0',reserved:'0',available:'0'});
    assert.deepEqual(shared.models, [{id:'configured-text',name:'configured-text',kind:'text',enabled:true},
      {id:'gateway',name:'工作区网关',kind:'gateway',enabled:true}]);
  });

  await t.test('reports missing and preparing dedicated databases with unavailable detail', async () => {
    dedicatedDatabases.delete('fixture');
    const unavailable = await get(enterpriseDetail);
    assert.equal(unavailable.workspace.storage, 'dedicated');
    assert.deepEqual(unavailable.database, {mode:'dedicated',state:'unavailable'});
    assert.deepEqual([unavailable.members,unavailable.wallet,unavailable.features,unavailable.models], [null,null,null,null]);

    await db.query(`INSERT INTO workspace_database_routes(workspace_id,database_key,binding_id,state)
      VALUES($1,'pending',$2,'preparing')`, [another.workspaceId, randomUUID()]);
    const preparing = await get(`${customers}/${another.workspaceId}`);
    assert.deepEqual(preparing.database, {mode:'dedicated',state:'preparing'});
    assert.deepEqual([preparing.members,preparing.wallet,preparing.features,preparing.models], [null,null,null,null]);
  });
});
