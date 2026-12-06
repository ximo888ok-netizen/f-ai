import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir,mkdtemp,readFile,readdir,rm,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { archiveTaskFilesOnce } from '../src/desktop-task-files.js';
import { migrate } from '../src/db.js';

test('desktop exports preserve creation-time folders, publish complete results and retry an unavailable destination',async t=>{
  const state=await mkdtemp(join(tmpdir(),'fai-task-export-')),root=join(state,'output-grants');
  const workspace=randomUUID(),account=randomUUID(),db=new PGlite();
  const start=Date.now()-60000,first=join(state,'first'),second=join(state,'second');
  async function grant(since,folder){
    const name=workspace+'_'+account+'_'+String(since).padStart(16,'0')+'_'+randomUUID().replaceAll('-','')+'.json';
    await writeFile(join(root,name),JSON.stringify({workspace,account,since,folder}));
    return name;
  }
  async function task(since,result){
    const id=randomUUID();
    await db.query(`INSERT INTO tasks(id,workspace_id,account_id,capability_id,provider_id,plugin_id,input,request_hash,idempotency_key,state,cost,created_at,result)
      VALUES($1,$2,$3,'model.chat','local','models','{}','hash',$1::uuid::text,'succeeded',1,$4,$5)`,[id,workspace,account,new Date(since),JSON.stringify(result)]);
    return id;
  }
  try {
    await migrate(db);await mkdir(root);await mkdir(first);
    await db.query("INSERT INTO accounts(id,email,password_hash,display_name,account_type) VALUES ($1,$2,'unused','Tester','enterprise')",[account,account+'@example.invalid']);
    await db.query("INSERT INTO workspaces(id,kind,name) VALUES ($1,'enterprise','Test')",[workspace]);
    await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES ($1,$2,'owner')",[workspace,account]);
    await db.query("INSERT INTO wallets(workspace_id,account_id) VALUES ($1,$2)",[workspace,account]);
    const asset=randomUUID(),bytes=Buffer.from([0,5,255]);
    await db.query(`INSERT INTO assets(id,workspace_id,account_id,name,media_type,source,purpose,data)
      VALUES ($1,$2,$3,'example.png','image/png','provider','image',$4)`,[asset,workspace,account,bytes]);
    await grant(start,first);const next=await grant(start+30000,second);
    await task(start-1,{text:'old'});const a=await task(start+10,{text:'first',files:[{assetId:asset}]});
    const b=await task(start+30010,{text:'second'});
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    await archiveTaskFilesOnce(db,state);
    assert.deepEqual(await readdir(first),['F-AI-'+a]);
    assert.equal(await readFile(join(first,'F-AI-'+a,'result.txt'),'utf8'),'first');
    assert.deepEqual(await readFile(join(first,'F-AI-'+a,'01-'+asset+'.png')),bytes);
    const status=join(root,'progress',next);
    assert.ok(JSON.parse(await readFile(status)).failed[b]);
    await mkdir(second);t.mock.timers.tick(31000);await archiveTaskFilesOnce(db,state);
    assert.equal(await readFile(join(second,'F-AI-'+b,'result.txt'),'utf8'),'second');
    assert.deepEqual(JSON.parse(await readFile(status)).failed,{});
    await writeFile(join(first,'F-AI-'+a,'result.txt'),'my edit');
    await archiveTaskFilesOnce(db,state);
    assert.equal(await readFile(join(first,'F-AI-'+a,'result.txt'),'utf8'),'my edit');
  }finally{await db.close();await rm(state,{recursive:true,force:true});}
});
