import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync, unzipSync, strToU8 } from 'fflate';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('workspace resources share only on request, and imported skill bundles change atomically',async t=>{
  const db=new PGlite();t.after(()=>db.close());await migrate(db);
  const app=await buildAuthTestApp({db});t.after(()=>app.close());
  async function call(method,url,account,payload,status=200){
    const headers=account?{authorization:'Bearer '+account.token,'x-workspace-id':account.workspace}:{};
    const res=await app.inject({method,url,headers,payload});assert.equal(res.statusCode,status,res.body.slice(0,250));return res;
  }
  async function user(label,type){
    const req=await registrationPayload(app,{type,email:label+'@example.test',password:'workspace-resource-test',displayName:label,workspaceName:label});
    const res=(await call('POST','/v1/auth/register',null,req,201)).json();return {...res,workspace:res.workspaces[0].id};
  }
  const owner=await user('resource-owner','enterprise'),other=await user('resource-member','personal');
  const invitation=(await call('POST','/v1/invitations',owner,{email:other.account.email,role:'member'},201)).json();
  await call('POST','/v1/invitations/accept',other,{token:invitation.token});
  const member={...other,workspace:owner.workspace};
  const root='/v1/resources';
  const folder=(await call('POST',root,owner,{kind:'folder',name:'交付'},201)).json().id;
  const id=(await call('POST',root,owner,{kind:'file',name:'测试',template:'md',parentId:folder},201)).json().id;
  const url=root+'/'+id;
  await call('GET',url,member,undefined,404);
  await call('POST',root,member,{kind:'folder',name:'非法子目录',parentId:folder},404);
  await call('DELETE',root+'/'+folder,owner,undefined,409);
  await call('PATCH',url,owner,{revision:1,content:'实际内容',shared:true},204);
  assert.equal((await call('GET',url+'/content',member)).body,'实际内容');
  assert.equal((await call('GET',url,member)).json().parentId,null);
  await call('PATCH',url,owner,{revision:1,name:'冲突.md'},409);
  await call('PUT',url+'/mark',member,{favorite:true,opened:true},204);
  for (const view of ['shared','recent','favorites'])assert.ok((await call('GET',root+'?view='+view,member)).json().items.some(e=>e.id===id));
  await call('PATCH',url,member,{revision:2,name:'其他.md'},404);
  await call('PATCH',url,owner,{revision:2,shared:false},204);
  assert.deepEqual((await call('GET',root+'?view=favorites',member)).json().items,[]);
  await call('GET',url+'/content',other,undefined,404);
  await call('POST',root,owner,{kind:'link',name:'无效网址',url:'javascript:void(0)'},400);
  const kb=(await call('POST','/v1/knowledge/bases',owner,{name:'共享知识'},201)).json();
  await call('PUT',root+'/knowledge-bookmarks/'+kb.id,member,{favorite:true},404);
  await call('PUT','/v1/knowledge/bases/'+kb.id+'/grants/'+member.account.id,owner,undefined,204);
  await call('PUT',root+'/knowledge-bookmarks/'+kb.id,member,{favorite:true},204);
  assert.equal((await call('GET',root+'/knowledge-bookmarks',member)).json().items[0].id,kb.id);
  await call('DELETE','/v1/knowledge/bases/'+kb.id+'/grants/'+member.account.id,owner,undefined,204);
  assert.deepEqual((await call('GET',root+'/knowledge-bookmarks',member)).json().items,[]);
  for(const [template,part] of [['docx','word/document.xml'],['xlsx','xl/workbook.xml'],['pptx','ppt/presentation.xml']]){
    const entry=(await call('POST',root,owner,{kind:'file',template,name:'文件'},201)).json();
    const download=await call('GET',root+'/'+entry.id+'/content',owner);
    assert.ok(unzipSync(download.rawPayload)[part]);
  }
  const source=name=>strToU8('---\nname: '+name+'\ndescription: 描述\n---\n真实指令');
  const bundle=items=>({format:'zip',dataBase64:Buffer.from(zipSync(Object.fromEntries(items.map((name,i)=>[i+'/SKILL.md',source(name)])))).toString('base64')});
  const pkg=bundle(['技能甲','技能乙']);
  const library='/v1/library';
  assert.equal((await call('POST',library+'/import/preview',owner,pkg)).json().items.length,2);
  await call('POST',library+'/import',member,pkg,403);
  const {items}= (await call('POST',library+'/import',owner,pkg,201)).json();
  assert.ok(items.every(e=>e.createdBy===owner.account.id));
  await call('POST',library+'/import',owner,bundle(['应回滚','技能甲']),409);
  assert.deepEqual((await call('GET',library+'?q='+encodeURIComponent('应回滚'),owner)).json().items,[]);
  const ids=items.map(e=>e.id);
  for(const enabled of [false,true]){
    await call('PUT',library+'/skills/batch',owner,{ids,operation:enabled?'enable':'disable'},204);
    assert.equal((await call('GET',library+'/'+ids[1],owner)).json().enabled,enabled);
  }
  await call('PUT',library+'/skills/batch',owner,{ids,operation:'remove'},204);
  await call('GET',library+'/'+ids[0],owner,undefined,404);
});
