import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres, rows } from '../src/db.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

async function fixture(t, cutover = false) {
  const database = url => url ? postgres(url) : new PGlite();
  const control = database(process.env.FAI_TEST_DATABASE_URL);
  const dedicated = cutover ? database(process.env.FAI_TEST_DEDICATED_DATABASE_URL) : null;
  const options = {db:control, dedicatedDatabases:new Map(dedicated ? [['resources',dedicated]] : [])};
  let app;
  t.after(async () => { await app?.close(); await dedicated?.close(); await control.close(); });
  await migrate(control);
  if (dedicated) await migrate(dedicated);
  app = await buildAuthTestApp(options);
  async function call(method, url, status, session, payload) {
    const headers = session && {authorization:'Bearer '+session.token,'x-workspace-id':session.workspace};
    const response = await app.inject({method,url,payload,headers});
    assert.equal(response.statusCode,status,method+' '+url+' '+response.body);
    return response.body ? response.json() : undefined;
  }
  async function register(name, type) {
    const payload = await registrationPayload(app,{
      email:name+'@example.test',displayName:name,password:'resources-audit-test',type,workspaceName:name,
    });
    const session = await call('POST','/v1/auth/register',201,undefined,payload);
    return {...session,workspace:session.workspaces[0].id};
  }
  return {control,dedicated,call,register};
}

const bases = '/v1/knowledge/bases';
const library = '/v1/library';
const history = '/v1/merchant/audit-events';
const secret = 'fixture-confidential-marker';
const definition = {name:secret,description:secret,instructions:secret,relatedIds:[]};

test('enterprise resource audit follows dedicated storage and grants without exposing content', async t => {
  const {control,dedicated,call,register} = await fixture(t,true);
  const owner = await register('resource-owner','enterprise');
  const other = await register('resource-other','enterprise');
  const personal = await register('resource-member','personal');
  const invitation = await call('POST','/v1/invitations',201,owner,{email:personal.account.email,role:'member'});
  await call('POST','/v1/invitations/accept',200,personal,{token:invitation.token});
  const member = {...personal,workspace:owner.workspace};
  const base = await call('POST',bases,201,owner,{name:secret});
  await cutoverWorkspace(control,dedicated,owner.workspace,'resources');
  const path = bases+'/'+base.id, documents = path+'/documents', grant = path+'/grants/'+member.account.id;
  await call('PATCH',path,200,owner,{name:secret+'2'});
  const doc = await call('POST',documents,201,owner,{name:secret,content:secret});
  await call('PATCH',documents+'/'+doc.id,200,owner,{content:secret+'2'});
  for (let attempt=0; attempt<2; attempt++) await call('PUT',grant,204,owner);
  assert.equal((await call('GET',documents+'/'+doc.id,200,member)).content,secret+'2');
  for (let attempt=0; attempt<2; attempt++) await call('DELETE',grant,204,owner);
  await call('GET',documents+'/'+doc.id,404,member);
  await call('DELETE',documents+'/'+doc.id,204,owner);
  await call('DELETE',path,204,owner);
  const builtin = (await call('GET',library+'?kind=skill',200,owner)).items.find(entry=>entry.builtin);
  const skill = await call('POST',library,201,owner,{...definition,kind:'skill'});
  const edited = await call('PUT',library+'/'+skill.id,200,owner,{...definition,description:secret+'2',revision:skill.revision});
  assert.equal(edited.revision,skill.revision+1);
  for (const entry of [builtin,skill]) {
    for (const enabled of [false,false,true,true]) await call('PUT',library+'/'+entry.id+'/state',200,owner,{enabled});
  }
  await call('DELETE',library+'/'+skill.id,204,owner);

  const all = (await call('GET',history+'?limit=100',200,owner)).items;
  const events = all.filter(e=>e.scope==='workspace');
  const actions = (id) => events.filter(event=>event.targetId===id).map(event=>event.action).sort();
  assert.deepEqual(actions(base.id),['knowledge-base.created','knowledge-base.deleted','knowledge-base.updated','knowledge-grant.created','knowledge-grant.revoked']);
  assert.deepEqual(actions(doc.id),['knowledge-document.created','knowledge-document.deleted','knowledge-document.updated']);
  assert.deepEqual(actions(skill.id),['library-entry.created','library-entry.deleted','library-entry.state-changed','library-entry.state-changed','library-entry.updated']);
  assert.deepEqual(actions(builtin.id),['library-entry.state-changed','library-entry.state-changed']);
  assert(!JSON.stringify(all).includes(secret));
  assert(events.every(e=>e.actorId===owner.account.id));
  assert(events.filter(e=>e.action.startsWith('knowledge-grant.')).every(e=>e.detail.accountId===member.account.id));
  assert(events.filter(e=>e.targetId===doc.id).every(e=>e.detail.baseId===base.id));
  for (const id of [skill.id,builtin.id]) {
    const changes = events.filter(e=>e.targetId===id && e.action==='library-entry.state-changed');
    assert.deepEqual(changes.map(e=>e.detail.enabled).sort(),[false,true]);
    assert(changes.every(e=>e.detail.kind==='skill' && Number.isInteger(e.detail.revision)));
  }
  assert(all.some(e=>e.scope==='identity' && e.action==='invitation.created'));
  const params = new URLSearchParams({limit:3}), pagedIds = [];
  while (pagedIds.length < all.length) {
    const page = await call('GET',history+'?'+params,200,owner);
    assert(page.items.length > 0);
    pagedIds.push(...page.items.map(entry=>entry.id));
    assert.equal(page.hasMore,pagedIds.length<all.length);
    const last = page.items.at(-1);
    params.set('beforeAt',last.occurredAt);
    params.set('beforeId',last.id);
  }
  assert.deepEqual(pagedIds,all.map(entry=>entry.id));
  assert.deepEqual(await rows(control,"SELECT id FROM merchant_events WHERE workspace_id=$1 AND scope='workspace'",[owner.workspace]),[]);
  const saved = await rows(dedicated,"SELECT id FROM merchant_events WHERE workspace_id=$1 AND scope='workspace'",[owner.workspace]);
  assert.deepEqual(saved.map(e=>e.id).sort(),events.map(e=>e.id).sort());
  await call('GET',history,403,member);
  assert.deepEqual((await call('GET',history+'?targetId='+base.id,200,other)).items,[]);

  const privateBase = await call('POST',bases,201,personal,{name:secret});
  const personalDocs = bases+'/'+privateBase.id+'/documents';
  const privateDoc = await call('POST',personalDocs,201,personal,{name:secret,content:secret});
  await call('PATCH',personalDocs+'/'+privateDoc.id,200,personal,{content:secret+'2'});
  await call('DELETE',bases+'/'+privateBase.id,204,personal);
  const personalSkill = await call('POST',library,201,personal,{...definition,kind:'skill'});
  await call('PUT',library+'/'+personalSkill.id+'/state',200,personal,{enabled:false});
  await call('DELETE',library+'/'+personalSkill.id,204,personal);
  assert.deepEqual(await rows(control,'SELECT id FROM merchant_events WHERE workspace_id=$1',[personal.workspace]),[]);
});

test('failed audit inserts roll back the resource, grant, index and skill state together', async t => {
  const {control,call,register} = await fixture(t);
  const owner = await register('rollback-owner','enterprise');
  const personal = await register('rollback-member','personal');
  const invite = await call('POST','/v1/invitations',201,owner,{email:personal.account.email,role:'member'});
  await call('POST','/v1/invitations/accept',200,personal,{token:invite.token});
  const member = {...personal,workspace:owner.workspace};
  const base = await call('POST',bases,201,owner,{name:secret});
  const grant = bases+'/'+base.id+'/grants/'+member.account.id;
  await call('PUT',grant,204,owner);
  const skills = (await call('GET',library+'?kind=skill',200,owner)).items;
  await control.query(`ALTER TABLE merchant_events ADD CHECK (action NOT IN
    ('knowledge-base.deleted','knowledge-document.created','knowledge-grant.revoked','library-entry.created','library-entry.state-changed'))`);
  const docs = bases+'/'+base.id+'/documents';
  await call('POST',docs,500,owner,{name:secret,category:secret,content:secret});
  assert.deepEqual((await call('GET',docs,200,owner)).items,[]);
  assert.deepEqual((await call('GET',bases+'/'+base.id+'/categories',200,owner)).items,[]);
  assert.deepEqual(await rows(control,'SELECT document_id FROM document_chunks'),[]);
  await call('DELETE',grant,500,owner);
  await call('DELETE',bases+'/'+base.id,500,owner);
  assert.deepEqual((await call('GET',bases,200,member)).items.map(item=>item.id),[base.id]);
  await call('POST',library,500,owner,{...definition,kind:'skill'});
  await call('PUT',library+'/'+skills[0].id+'/state',500,owner,{enabled:false});
  assert.deepEqual((await call('GET',library+'?kind=skill',200,owner)).items,skills);
  const events = (await call('GET',history,200,owner)).items.filter(e=>e.scope==='workspace');
  assert.deepEqual(events.map(e=>e.action).sort(),['knowledge-base.created','knowledge-grant.created']);
});
