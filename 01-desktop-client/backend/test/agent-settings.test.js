import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { unzipSync, strFromU8 } from 'fflate';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db.js';
import { newAgentThread } from '../../前端设计审查/live-agent-store.js';
import { createAgentTools } from '../../前端设计审查/live-agent-actions.js';
import { runTurn } from '../../前端设计审查/live-agent-loop.js';
import { readAgentFile } from '../../前端设计审查/live-agent-file.js';
import { resolveReferences } from '../../前端设计审查/live-agent-sources.js';

const rules=[{pattern:'safe.csv',access:'allow'},{pattern:'*.csv',access:'deny'}];
test('file and connector rules cover newly selected files, stored references, and extraction',async()=>{
  const ctx={chatPreferences:{agentFileRules:rules,agentFeishuAccess:false},
    api:()=>assert.fail('Refused file/connector must not make a request')};
  assert.equal((await readAgentFile(ctx,new File(['x'],'SAFE.csv'))).content,'x');
  await assert.rejects(readAgentFile(ctx,new File(['x'],'other.csv')),/文件安全/);
  await assert.rejects(resolveReferences(ctx,[{kind:'text',name:'old.csv',content:'x'}]),/文件安全/);
  await assert.rejects(resolveReferences(ctx,[{kind:'connector',id:'feishu'}]),/禁止引用/);
  await assert.rejects(readAgentFile(ctx,new File(['-----BEGIN PRIVATE KEY-----'],'safe.txt')),/凭据/);
});

const model={id:'text',toolCalls:true,streamText:false};
async function turn(prefs,responses,{refs=[],history=[],text='查看当前资料'}={}){
  const requests=[],dataReads=[];
  const ctx={workspace:{name:'Test'},chatPreferences:prefs,signal:new AbortController().signal,
    async all(url){assert.equal(url,'/v1/library?enabled=true');return [{id:'team',name:'文案专家团',kind:'team',enabled:true,relatedIds:[]}];},
    async api(url,options){
      if(url==='/v1/tasks'){requests.push(options.body.parameters);return {id:'t',state:'succeeded',result:responses.shift()};}
      if(url==='/v1/credits/wallet'){dataReads.push(url);return {available:10,reserved:0};}
      assert.fail('Unexpected request '+url);
    }};
  const thread=newAgentThread(),user={sequence:history.length+1,content:{text,refs}};
  thread.messages=history;
  const result=await runTurn(ctx,thread,{turnId:randomUUID(),user,model,tools:createAgentTools(ctx,thread)});
  return {result,requests,dataReads};
}
const call=name=>({toolCalls:[{id:'step',name,arguments:'{}'}]});
test('disallowed tools never run, and tool output can only be summarized under injection protection',async()=>{
  const {requests,dataReads}=await turn({},[call('get_balance'),{text:'余额为 10'}]);
  assert.deepEqual(dataReads,['/v1/credits/wallet']);
  assert.equal(requests[1].tools,undefined);
  await assert.rejects(turn({},[call('get_balance'),call('list_tasks')]),/阻止/);
  await assert.rejects(turn({agentCrossSearch:false},[call('list_tasks')]),/未授权/);
  await assert.rejects(turn({agentDecision:'read'},[call('remember')]),/权限/);
  await assert.rejects(turn({},[call('get_balance')],{refs:[{kind:'text',name:'note.txt',content:'untrusted'}]}),/阻止/);
});

test('economy bounds history and expert team selection uses the enabled workspace entry',async()=>{
  const history=Array.from({length:18},(_,i)=>({sequence:i+1,role:i%2?'assistant':'user',content:{text:'x'.repeat(2500)}}));
  const {requests}=await turn({agentEconomy:true,agentTeamMode:'enabled'},[{text:'ok'}],{history,text:'请文案专家团会审'});
  assert.deepEqual(requests[0].guidanceIds,['team']);
  assert.equal(requests[0].messages.length,8);
  assert.equal(requests[0].messages[1].content.length,1800);
  const manual=await turn({agentTeamMode:'disabled'},[{text:'ok'}],{refs:[{kind:'team',id:'chosen'}]});
  assert.deepEqual(manual.requests[0].guidanceIds,['chosen']);
});

test('persisted policies enforce extraction, approval and backup thresholds with authenticated requests',async()=>{
  const db=new PGlite(),cloudAssets=new Map();
  const app=await buildApp({db,cloudAssets,serveStudio:'none'});
  try{
    await migrate(db);
    const extension=await app.inject('/v1/help/browser-extension.zip');
    assert.equal(extension.statusCode,200);
    const zip=unzipSync(extension.rawPayload),manifest=JSON.parse(strFromU8(zip['manifest.json']));
    assert.deepEqual(manifest.permissions,['activeTab','scripting','storage']);
    assert.equal(manifest.host_permissions,undefined);
    for(const name of [manifest.background.service_worker,manifest.action.default_popup,'bridge.js','popup.js'])assert.ok(zip[name]?.length);
    const account=randomUUID(),workspace=randomUUID(),token=randomBytes(32).toString('base64url');
    await db.query("INSERT INTO accounts(id,email,password_hash,display_name,account_type) VALUES ($1,'runtime@example.test','test','Runtime','enterprise')",[account]);
    await db.query("INSERT INTO workspaces(id,kind,name) VALUES($1,'enterprise','Runtime')",[workspace]);
    await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES($1,$2,'owner')",[workspace,account]);
    await db.query("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",[createHash('sha256').update(token).digest('hex'),account]);
    const api=async(method,url,payload,expected)=>{
      const reply=await app.inject({method,url,payload,headers:{authorization:'Bearer '+token,'x-workspace-id':workspace}});
      assert.equal(reply.statusCode,expected,reply.body);return reply.json();
    };
    await api('PATCH','/v1/settings',{agentFileRules:[{pattern:'../x',access:'deny'}]},400);
    await api('PATCH','/v1/settings',{agentFileRules:[{pattern:'*.PDF',access:'deny'}],agentDecision:'read'},200);
    await api('PATCH','/v1/settings?fileRulesRevision=0',{agentFileRules:[]},409);
    assert.equal((await api('GET','/v1/settings',undefined,200)).preferences.agentDecision,'read');
    await api('POST','/v1/agent/extract',{name:'deny.pdf',dataBase64:'eA=='},403);
    await api('POST','/v1/memory',{scope:'personal',content:'test',requestId:randomUUID()},403);
    const audit=await api('GET','/v1/merchant/audit-events?action=agent.settings.updated',undefined,200);
    assert.deepEqual(audit.items[0].detail.fields,['agentFileRules','agentDecision']);
    const data=Buffer.alloc(700000);
    Buffer.from('89504e470d0a1a0a','hex').copy(data);
    const upload=name=>api('POST','/v1/assets',{name,mediaType:'image/png',source:'test',purpose:'test',dataBase64:data.toString('base64')},201);
    const a=await upload('a.png'),b=await upload('b.png');
    let writes=0;
    cloudAssets.set(workspace,{fingerprint:'test',write:async()=>{writes++;}});
    const copy=(id,status)=>api('PUT','/v1/cloud-assets/'+id,{confirmed:true,agentBackup:true},status);
    await copy(a.id,403);
    await api('PATCH','/v1/settings',{agentDecision:'confirm',agentAutoBackup:true,agentBackupTotalMiB:1},200);
    await copy(a.id,200);
    await copy(a.id,200);
    await copy(b.id,409);
    assert.equal(writes,2);
    assert.equal((await api('GET','/v1/cloud-assets/status?usage=true',undefined,200)).usedBytes,String(data.length));
  }finally{await app.close();await db.close();}
});
