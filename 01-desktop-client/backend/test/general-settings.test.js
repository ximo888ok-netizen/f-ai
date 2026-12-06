import assert from 'node:assert/strict';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db.js';
import { notify } from '../src/notifications.js';

test('trusted source refresh respects consent, source ownership and local edits',async()=>{
  const db=new PGlite(),workspace=randomUUID(),account=randomUUID();
  const token=randomBytes(32).toString('base64url');
  let app;
  try{
    await migrate(db);
    await db.query("INSERT INTO accounts(id,email,password_hash,display_name,account_type) VALUES ($1,$2,'unused','Tester','enterprise')",[account,account+'@example.invalid']);
    await db.query("INSERT INTO workspaces(id,kind,name) VALUES ($1,'enterprise','Settings test')",[workspace]);
    await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES ($1,$2,'owner')",[workspace,account]);
    await db.query("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')",[createHash('sha256').update(token).digest('hex'),account]);
    app=await buildApp({db});await app.ready();
    const headers={authorization:'Bearer '+token,'x-workspace-id':workspace};
    async function api(method,url,payload,code=200){
      const response=await app.inject({method,url,headers,payload});
      assert.equal(response.statusCode,code,response.body);
      return response.json();
    }
    const source=randomUUID(),other=randomUUID();
    const refresh=(id,revision,text)=>api('PUT','/v1/skill-markets/'+id,{revision,kind:'folder',name:id,
      files:[Buffer.from('---\nname: Test skill\ndescription: Test\n---\n'+text).toString('base64')]},revision?200:201);
    const installed=()=>api('GET','/v1/library').then(r=>r.items.find(i=>i.name==='Test skill'));
    await refresh(source,0,'Initial');assert.equal(await installed(),undefined);
    await api('PATCH','/v1/settings',{autoInstallSkills:true,autoUpdateSkills:true,scheduledNotifications:false});
    await refresh(source,1,'Trusted');
    const skill=await installed();assert.equal(skill.instructions,'Trusted');
    await refresh(other,0,'Same name, different source');assert.equal((await installed()).instructions,'Trusted');
    await refresh(source,2,'Refreshed');assert.equal((await installed()).instructions,'Refreshed');
    await api('PUT','/v1/library/'+skill.id,{name:skill.name,description:skill.description,instructions:'User edit',revision:2,relatedIds:[]});
    await refresh(source,3,'Newer');assert.equal((await installed()).instructions,'User edit');
    await notify(db,workspace,account,'schedule','task.succeeded','schedule-test',{});
    await notify(db,workspace,account,'task','task.succeeded','ordinary-test',{});
    assert.equal((await api('GET','/v1/notifications')).items.length,1);
  }finally{await app?.close();await db.close();}
});
