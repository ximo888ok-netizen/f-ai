import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { buildAuthTestApp, registrationPayload } from './identity-fixture.js';

export async function credentialFixture(t) {
  const url = process.env.FAI_TEST_DATABASE_URL;
  const db = url ? postgres(url) : new PGlite();
  const dedicatedDatabases = new Map();
  const calls = [];
  const keys = [0,1,2,3].map(() => randomBytes(24).toString('hex'));
  let onProbe;
  const upstream = createServer(async (req, res) => {
    const credential = keys.indexOf(req.headers.authorization?.slice(7));
    calls.push({ path:req.url, credential });
    if (credential < 0) return res.writeHead(401).end();
    if (req.url === '/v1/models') await onProbe?.();
    res.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify(
      req.url === '/v1/models' ? { data:[{ id:'chat' }] } : { choices:[{ message:{content:'test reply'} }] }));
  });
  await new Promise(resolve => upstream.listen(0,'127.0.0.1',resolve));
  const origin = 'http://127.0.0.1:' + upstream.address().port;
  const env = { FAI_MERCHANT_MODEL_KEY:randomBytes(32).toString('base64'), FAI_MERCHANT_MODEL_TRUSTED_ORIGINS:origin };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k,process.env[k]]));
  Object.assign(process.env,env);
  const providers = createProviders();
  const logs = [];
  const options = { db, providers, dedicatedDatabases, logger:{stream:{write:line => logs.push(line)}} };
  let app;
  t.after(async () => {
    for (const [k,v] of Object.entries(previous)) { if(v === undefined) delete process.env[k]; else process.env[k]=v; }
    await app?.close();
    for (const target of dedicatedDatabases.values()) await target.close();
    await db.close();
    upstream.closeAllConnections();
    await new Promise(resolve => upstream.close(resolve));
  });
  await migrate(db);
  const restart = async () => { await app?.close(); app = await buildAuthTestApp(options); };
  await restart();
  async function send(method,url,headers,payload,status=200) {
    const res = await app.inject({ method,url,headers,payload });
    assert.ok(keys.every(key => !res.body.includes(key)), 'public response contains a fixture key');
    assert.equal(res.statusCode,status,method+' '+url+' '+res.body);
    return res.json();
  }
  async function signup(type='enterprise') {
    const email = randomUUID()+'@example.test';
    const result = await send('POST','/v1/auth/register',{},await registrationPayload(app,{
      email,displayName:'Fixture',type,workspaceName:'Enterprise',password:'credential-fixture-password',
    }),201);
    return { email, account:result.account.id, workspace:result.workspaces[0].id,
      headers:{ authorization:'Bearer '+result.token,'x-workspace-id':result.workspaces[0].id } };
  }
  const owner = await signup();
  const create = (id='chat',protocol='chat-completions',checkModels=true) =>
    send('POST','/v1/merchant/models',owner.headers,{ id,name:id,protocol,model:id,checkModels,baseUrl:origin+'/v1',apiKey:keys[0] },201);
  const rotate = (id,key,revision,status=200,session=owner.headers) =>
    send('PATCH','/v1/merchant/models/'+id+'/credentials',session,{apiKey:keys[key],revision},status);
  const directory = async (id='chat') => (await send('GET','/v1/merchant/connections',owner.headers)).items.find(c => c.id===id && c.kind==='model');
  const toggle = (id,enabled,revision,status=200) => send('PUT','/v1/merchant/connections/model/'+id,owner.headers,{enabled,revision},status);
  const probe = (status=200) => send('POST','/v1/merchant/connections/model/chat/check',owner.headers,undefined,status);
  return { db,dedicatedDatabases,owner,providers,keys,calls,logs,create,rotate,directory,toggle,probe,signup,send,restart,
    onProbe:fn => { onProbe=fn; }, get app() { return app; } };
}
