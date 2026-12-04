import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { zipSync, strToU8 } from 'fflate';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { migrate } from '../src/db.js';

test('workspace skill sources persist editable snapshots and install selected declarations atomically',async t=>{
  const db=new PGlite();
  let app;
  t.after(async()=>{await app?.close();await db.close();});
  await migrate(db);
  app=await buildAuthTestApp({db});
  async function send(method,url,status,headers,payload) {
    const res=await app.inject({method,url,headers,payload});
    assert.equal(res.statusCode,status,res.body);
    return res.body?res.json():null;
  }
  async function register(type='personal') {
    const user=await send('POST','/v1/auth/register',201,{},await registrationPayload(app,{
      type,workspaceName:'技能市场工作区',displayName:'技能来源验收',email:randomUUID()+'@example.test',password:'skill-market-secret',
    }));
    return {authorization:'Bearer '+user.token,'x-workspace-id':user.workspaces[0].id};
  }
  const owner=await register('enterprise'),other=await register(),id=randomUUID(),url='/v1/skill-markets/'+id;
  const md=name=>'---\nname: '+name+'\ndescription: 导入测试\n---\n整理工作区的输入信息。';
  const archive=Buffer.from(zipSync({'a/SKILL.md':strToU8(md('市场技能甲')),'b/SKILL.md':strToU8(md('市场技能乙')),
    'unused.js':strToU8('This is never imported')})).toString('base64');
  const body={revision:0,name:'团队技能',kind:'zip',files:[archive]};
  const created=await send('PUT',url,201,owner,body);
  assert.equal(created.count,2);
  assert.equal((await send('PUT',url,200,owner,body)).revision,1);
  await send('GET',url,404,other);
  await send('POST',url+'/package',404,other,{revision:1,indices:[0]});
  assert.deepEqual((await send('GET','/v1/skill-markets',200,other)).items,[]);
  const {account}=await send('GET','/v1/auth/me',200,other);
  const invite=await send('POST','/v1/invitations',201,owner,{email:account.email,role:'member'});
  await send('POST','/v1/invitations/accept',200,other,{token:invite.token});
  const member={...other,'x-workspace-id':owner['x-workspace-id']};
  await send('GET',url,200,member);
  await send('PUT',url,403,member,body);
  await send('POST',url+'/package',403,member,{revision:1,indices:[0]});
  await send('DELETE',url+'?revision=1',403,member);
  const snapshot=await send('GET',url,200,owner);
  assert.deepEqual(snapshot.items.map(e=>e.name),['市场技能甲','市场技能乙']);
  assert.equal(snapshot.items[1].instructions,'整理工作区的输入信息。');
  const chosen=await send('POST',url+'/package',200,owner,{revision:1,indices:[1]});
  assert.deepEqual((await send('POST','/v1/library/import',201,owner,chosen)).items.map(e=>e.name),['市场技能乙']);
  const both=await send('POST',url+'/package',200,owner,{revision:1,indices:[0,1]});
  await send('POST','/v1/library/import',409,owner,both);
  assert.equal((await send('GET','/v1/library?limit=100',200,owner)).items.some(e=>e.name==='市场技能甲'),false);
  const folder={revision:1,name:'团队技能',kind:'folder',files:[Buffer.from(md('新版技能')).toString('base64')]};
  await send('PUT',url,200,owner,folder);
  await send('POST',url+'/package',409,owner,{revision:1,indices:[0]});
  await send('PUT',url,409,owner,{...folder,revision:1,name:'过期写入'});
  assert.equal((await send('GET',url,200,owner)).items[0].name,'新版技能');
  await send('DELETE',url+'?revision=1',409,owner);
  await send('DELETE',url+'?revision=2',204,owner);
  assert.deepEqual((await send('GET','/v1/skill-markets',200,owner)).items,[]);
  assert.ok((await send('GET','/v1/library?limit=100',200,owner)).items.some(e=>e.name==='市场技能乙'));
});
