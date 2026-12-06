import { strict as assert } from 'node:assert';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db.js';
import { withAgentMemory } from '../src/agent-conversations.js';

test('cloud memory preference and reset only affect the signed-in member in the active workspace',async t=>{
  const db=new PGlite();
  const app=await buildApp({db,serveStudio:'none'});
  t.after(async()=>{await app.close();await db.close();});
  await migrate(db);
  const [owner,peer,workspace,other]=Array.from({length:4},()=>randomUUID());
  for(const id of [owner,peer])await db.query(
    "INSERT INTO accounts(id,email,password_hash,display_name,account_type) VALUES ($1,$2,'unused','Test','enterprise')",
    [id,id+'@example.invalid']);
  for(const id of [workspace,other]){
    await db.query("INSERT INTO workspaces(id,kind,name) VALUES ($1,'enterprise','Test')",[id]);
    await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES ($1,$2,'owner'),($1,$3,'member')",[id,owner,peer]);
  }
  const token=randomBytes(32).toString('base64url');
  await db.query("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')",
    [createHash('sha256').update(token).digest('hex'),owner]);
  for(const [space,account,scope,content] of [
    [workspace,owner,'personal','my note'],[workspace,peer,'personal','peer note'],
    [workspace,owner,'enterprise','team note'],[other,owner,'personal','other workspace note'],
  ])await db.query('INSERT INTO memory_items(id,workspace_id,account_id,scope,content) VALUES ($1,$2,$3,$4,$5)',
    [randomUUID(),space,account,scope,content]);
  const api=(method,url,payload)=>app.inject({method,url,payload,headers:{authorization:'Bearer '+token,'x-workspace-id':workspace}});
  const context=async()=>JSON.stringify(await withAgentMemory(db,{accountId:owner,workspaceId:workspace,kind:'enterprise'},[]));
  assert.match(await context(),/my note/);
  const saved=await api('PATCH','/v1/settings',{cloudMemory:false,assistantPersona:'简洁',localMemoryEnabled:false});
  assert.equal(saved.statusCode,200,saved.body);
  assert.equal(saved.json().preferences.assistantPersona,'简洁');
  assert.doesNotMatch(await context(),/my note|peer note|other workspace note/);
  assert.match(await context(),/team note/);
  assert.equal((await api('GET','/v1/memory?scope=personal')).json().items.length,1);
  assert.equal((await api('DELETE','/v1/memory/personal/all')).statusCode,204);
  assert.equal((await api('DELETE','/v1/memory/personal/all')).statusCode,204);
  assert.deepEqual((await db.query('SELECT content FROM memory_items ORDER BY content')).rows.map(r=>r.content),
    ['other workspace note','peer note','team note']);
});
