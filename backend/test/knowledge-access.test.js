import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres, row } from '../src/db.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { dedicatedRestoreFixture } from '../test-support/credential-restore-fixture.js';
import { setSourceAccess } from '../src/knowledge-access.js';

const bases='/v1/knowledge/bases';
const knowledgeSearch='/v1/knowledge/search';
const conversations='/v1/customer-service/conversations';
const makeDatabase=url=>url?postgres(url):new PGlite();
async function fixture(t,withDedicated=false) {
  const control=makeDatabase(process.env.FAI_TEST_DATABASE_URL);
  let app,target;
  t.after(async()=>{await app?.close();await target?.close();await control.close();});
  const archive=withDedicated?await dedicatedRestoreFixture(t):null;
  target=archive?.db;
  const dedicatedDatabases=new Map(target?[['access-fixture',target]]:[]);
  async function restore() {
    target=await archive.restore();
    dedicatedDatabases.set('access-fixture',target);
    return target;
  }
  await migrate(control);
  if(target)await migrate(target);
  app=await buildAuthTestApp({db:control,dedicatedDatabases,serveStudio:'none'});
  async function api(user,method,url,status=200,payload) {
    const headers=user?{authorization:'Bearer '+user.token,'x-workspace-id':user.workspace}:{};
    const response=await app.inject({method,url,payload,headers});
    assert.equal(response.statusCode,status,method+' '+url+' '+response.body);
    return response.body?response.json():null;
  }
  async function register(type) {
    const payload=await registrationPayload(app,{email:randomUUID()+'@example.test',displayName:'Synthetic editor',
      password:randomUUID()+'Aa1',type,workspaceName:'QA '+type});
    const session=await api(null,'POST','/v1/auth/register',201,payload);
    return {...session,workspace:session.workspaces[0].id};
  }
  const owner=await register('enterprise');
  const personal=await register('personal');
  const invite=await api(owner,'POST','/v1/invitations',201,{email:personal.account.email,role:'member'});
  await api(personal,'POST','/v1/invitations/accept',200,{token:invite.token});
  const member={...personal,workspace:owner.workspace};
  const base=await api(owner,'POST',bases,201,{name:'售后准则',purpose:'general'});
  const path=bases+'/'+base.id;
  await api(owner,'PUT',path+'/grants/'+member.account.id,204);
  return {control,target,dedicatedDatabases,owner,personal,member,register,api,base,path,restore};
}

test('knowledge access governs search, documents, classifications, statistics, inherited revocation and old answers',async t=>{
  const {control,owner,member,api,base,path}=await fixture(t);
  const listing=path+'/documents';
  const doc=await api(owner,'POST',listing,201,{name:'质保流程',content:'本产品质保一年。',category:'质保制度',customerScope:{general:true}});
  const detail=listing+'/'+doc.id,access=detail+'/access',identity='/v1/knowledge/identities/'+member.account.id;
  const search=async()=> (await api(member,'POST',knowledgeSearch,200,{query:'质保',baseIds:[base.id]})).items;
  const ask=async (url,clientId=randomUUID())=>api(member,'POST',url,201,{content:'质保多久？',clientId});
  const thread=await api(member,'POST',conversations,201,{subject:'查售后',knowledgeBaseIds:[base.id]});
  const messages=conversations+'/'+thread.id+'/messages';
  assert.equal((await ask(messages)).assistant.sources[0].documentId,doc.id);
  assert.equal((await api(owner,'GET',access)).revision,1);
  await api(member,'GET',access,403);
  await api(member,'PUT',identity,403,{principals:['group:support'],confidential:true,revision:0});
  await api(owner,'PUT',identity,400,{principals:['user:'+owner.account.id],confidential:true,revision:0});
  const policy={classification:'internal',principals:['department:售后'],revision:1};
  await api(owner,'PUT',access,400,{...policy,principals:['user:'+randomUUID()]});
  await api(owner,'PUT',access,200,policy);
  await api(owner,'PUT',access,409,policy);
  await api(member,'GET',detail,404);
  assert.deepEqual(await search(),[]);
  assert.deepEqual((await api(member,'GET',listing)).items,[]);
  assert.deepEqual((await api(member,'GET',path+'/categories')).items,[]);
  const stats=await api(member,'GET','/v1/knowledge/summary');
  assert.equal(stats.documents,0);
  assert.equal(stats.chunks,0);
  assert.ok(!JSON.stringify(await api(member,'GET',messages)).includes('质保一年'));
  const groups={principals:['department:售后','position:主管','group:support'],confidential:false,revision:0};
  await api(owner,'PUT',identity,200,groups);
  await api(owner,'PUT',identity,409,groups);
  assert.equal((await search())[0].documentId,doc.id);
  assert.equal((await ask(messages)).assistant,null,'internal information cannot be quoted to a customer');
  await api(owner,'PUT',access,200,{classification:'confidential',principals:['position:主管'],revision:2});
  await api(member,'GET',detail,404);
  await api(owner,'PUT',identity,200,{...groups,revision:1,confidential:true});
  await api(member,'GET',detail);
  await api(owner,'PUT',access,200,{classification:'public',principals:['user:'+member.account.id],revision:3});
  const sync=tags=>control.transaction(tx=>setSourceAccess(tx,{context:{workspaceId:owner.workspace,
    kind:'enterprise',accountId:owner.account.id},id:randomUUID()},doc.id,tags));
  await sync(['group:support']);
  await api(member,'GET',detail);
  await api(owner,'GET',detail,404);
  await api(owner,'GET',detail+'/versions',404);
  await api(owner,'DELETE',path,403);
  await api(owner,'PATCH',detail,404,{revision:1,content:'不应保存'});
  await sync([]);
  assert.deepEqual(await search(),[]);
  await api(member,'GET',detail,404);
  await sync(null);
  await api(member,'GET',detail);
  await api(owner,'DELETE',path+'/grants/'+member.account.id,204);
  await api(member,'GET',detail,404);
});

test('legacy document edits need a recent read in the same session and never supersede an intervening edit',async t=>{
  const {control,owner,member,api,path}=await fixture(t);
  await control.query("UPDATE memberships SET role='admin' WHERE workspace_id=$1 AND account_id=$2",[owner.workspace,member.account.id]);
  const doc=await api(owner,'POST',path+'/documents',201,{name:'售后',content:'规则一'});
  const detail=path+'/documents/'+doc.id;
  await control.query(`UPDATE document_chunks SET source='{"page":3}'::jsonb WHERE document_id=$1`,[doc.id]);
  await api(owner,'PATCH',detail,200,{name:'售后条例',content:'规则一'});
  assert.equal((await row(control,'SELECT source FROM document_chunks WHERE document_id=$1',[doc.id])).source.page,3);
  await api(owner,'GET',detail);
  await api(member,'PATCH',detail,409,{content:'未读写入'});
  await api(owner,'PATCH',detail,200,{content:'规则二'});
  await api(owner,'PATCH',detail,409,{content:'旧表单重复提交'});
  assert.equal((await api(owner,'GET',detail)).revision,3);
  await api(member,'GET',detail);
  assert.equal((await api(owner,'PATCH',detail,200,{content:'规则三'})).revision,4);
  await api(member,'PATCH',detail,409,{content:'并发过期写入'});
  assert.equal((await api(member,'GET',detail)).content,'规则三');
  await api(member,'PATCH',detail,409,{revision:2,content:'显式过期版本'});
  await api(member,'PATCH',detail,200,{content:'规则四'});
  const restored=await api(owner,'PATCH',detail,200,{revision:5,restoreRevision:1});
  assert.equal(restored.publication,'draft');
  assert.equal((await row(control,'SELECT source FROM document_chunks WHERE document_id=$1',[doc.id])).source.page,3);
});

test('a personal owner can submit only the confirmed revision to a routed enterprise review queue',async t=>{
  const {control,target,dedicatedDatabases,owner,member,personal,register,api,path,base,restore}=await fixture(t,true);
  const other=await register('personal');
  const privateBase=await api(personal,'POST',bases,201,{name:'私人空间'});
  const privateUrl=bases+'/'+privateBase.id+'/documents';
  const original=await api(personal,'POST',privateUrl,201,{name:'个人心得',content:'合成售后准则',category:'不复制此分类',
    classification:'internal',customerScope:{general:true}});
  const originalAccess=privateUrl+'/'+original.id+'/access';
  assert.equal((await api(personal,'GET',originalAccess)).classification,'internal');
  assert.equal((await api(personal,'POST',knowledgeSearch,200,{query:'售后'})).items[0].documentId,original.id);
  const privateThread=await api(personal,'POST',conversations,201,{subject:'个人资料',knowledgeBaseIds:[privateBase.id]});
  const privateMessages=conversations+'/'+privateThread.id+'/messages';
  assert.equal((await api(personal,'POST',privateMessages,201,{content:'售后'})).assistant,null);
  await api(personal,'PUT',originalAccess,200,{classification:'public',principals:null,revision:1});
  assert.equal((await api(personal,'POST',privateMessages,201,{content:'售后'})).assistant.sources[0].documentId,original.id);
  const scoped=await api(owner,'POST',path+'/documents',201,{name:'受控文档',content:'甜瓜常温保质期七天。',customerScope:{general:true}});
  const scopedUrl=path+'/documents/'+scoped.id;
  const identity='/v1/knowledge/identities/'+member.account.id;
  await api(owner,'PUT',identity,200,{principals:['department:品控','group:green'],confidential:false,revision:0});
  await api(owner,'PUT',scopedUrl+'/access',200,{principals:['department:品控'],classification:'public',revision:1});
  await control.transaction(tx=>setSourceAccess(tx,{context:{workspaceId:owner.workspace,kind:'enterprise',
    accountId:owner.account.id},id:randomUUID()},scoped.id,['group:green']));
  const thread=await api(member,'POST',conversations,201,{subject:'甜瓜',knowledgeBaseIds:[base.id]});
  const messages=conversations+'/'+thread.id+'/messages';
  const initial=await api(member,'POST',messages,201,{content:'保质期多久？'});
  assert.equal(initial.assistant.sources[0].documentId,scoped.id);
  await cutoverWorkspace(control,target,owner.workspace,'access-fixture');
  assert.equal(await row(control,'SELECT 1 FROM documents WHERE id=$1',[scoped.id]),undefined);
  await api(owner,'GET',scopedUrl,404);
  await api(member,'GET',scopedUrl);
  assert.ok(JSON.stringify(await api(member,'GET',messages)).includes('甜瓜常温保质期七天'));
  const form={requestId:randomUUID(),sourceWorkspaceId:personal.workspace,sourceDocumentId:original.id,sourceRevision:1,confirm:true};
  const submit=(who,status,details={})=>api(who,'POST',path+'/submissions',status,{...form,...details});
  await submit(member,400,{confirm:false});
  await submit(member,404,{sourceWorkspaceId:other.workspace});
  await submit(owner,404);
  await submit(member,409,{sourceRevision:2});
  const created=await submit(member,201);
  assert.equal(created.publication,'pending');
  assert.equal((await submit(member,200)).documentId,created.documentId);
  assert.equal((await submit(member,200,{requestId:randomUUID()})).documentId,created.documentId);
  const detail=path+'/documents/'+created.documentId;
  await api(member,'GET',detail,404);
  const copy=await api(owner,'GET',detail);
  assert.equal(copy.content,'合成售后准则');
  assert.equal(copy.category,'');
  assert.equal(copy.customerScope,null);
  assert.equal(await row(control,'SELECT 1 FROM documents WHERE id=$1',[copy.id]),undefined);
  assert.equal(await row(target,'SELECT 1 FROM documents WHERE id=$1',[original.id]),undefined);
  await api(owner,'PATCH',detail,200,{revision:1,publication:'published'});
  await api(member,'GET',detail);
  assert.equal((await api(owner,'GET',detail+'/access')).classification,'internal');
  await api(personal,'PATCH',privateUrl+'/'+original.id,200,{revision:1,content:'未提交的第二版'});
  assert.equal((await api(member,'GET',detail)).content,'合成售后准则');
  await submit(member,409,{sourceRevision:2});
  const recovered=await restore();
  assert.equal((await api(member,'GET',detail)).content,'合成售后准则');
  assert.equal(await row(recovered,'SELECT 1 FROM documents WHERE id=$1',[original.id]),undefined);
  assert.equal((await row(recovered,'SELECT document_id FROM knowledge_submissions WHERE request_id=$1',[form.requestId])).document_id,copy.id);
  await api(owner,'GET',scopedUrl,404);
  await api(member,'GET',scopedUrl);
  assert.ok(JSON.stringify(await api(member,'GET',messages)).includes('甜瓜常温保质期七天'));
  await api(owner,'PUT',identity,200,{principals:['department:品控'],confidential:false,revision:1});
  await api(member,'GET',scopedUrl,404);
  assert.ok(!JSON.stringify(await api(member,'GET',messages)).includes('甜瓜常温保质期七天'));
  dedicatedDatabases.clear();
  await submit(member,503,{sourceRevision:2,requestId:randomUUID()});
  assert.equal(await row(control,'SELECT 1 FROM knowledge_submissions WHERE workspace_id=$1',[owner.workspace]),undefined);
});
