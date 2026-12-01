import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {migrate} from '../src/db.js';
import {buildAuthTestApp,registrationPayload} from '../test-support/identity-fixture.js';
import {generateText,textRequest} from '../src/model-text.js';
import {validateChatConversation} from '../src/model-chat.js';
import {createAgentStore,newAgentThread} from '../../前端设计审查/live-agent-store.js';
import {localAgentReply} from '../../前端设计审查/live-agent-dialogue.js';
import {runTurn} from '../../前端设计审查/live-agent-loop.js';

test('a long account history is reachable through the selector and all pages retain sequence order',async t=>{
  const db=new PGlite();await migrate(db);const app=await buildAuthTestApp({db});
  t.after(async()=>{await app.close();await db.close();});
  const payload=await registrationPayload(app,{type:'personal',displayName:'测试用户',email:'paging@example.test',password:'synthetic-test-pass'});
  const registration=await app.inject({method:'POST',url:'/v1/auth/register',payload});
  assert.equal(registration.statusCode,201,registration.body);
  const {token,account,workspaces}=registration.json(),workspace=workspaces[0],id=randomUUID();
  const headers={authorization:'Bearer '+token,'x-workspace-id':workspace.id};
  const api=async url=>{const r=await app.inject({url,headers});assert.equal(r.statusCode,200,r.body.slice(0,100));return r.json();};
  await db.query("INSERT INTO agent_conversations(id,workspace_id,account_id,title,updated_at) VALUES ($1,$2,$3,'旧会话',now()-interval '1 day')",[id,workspace.id,account.id]);
  await db.query("INSERT INTO agent_conversations(id,workspace_id,account_id,title) SELECT gen_random_uuid(),$1,$2,'新会话'||i FROM generate_series(1,105) i",[workspace.id,account.id]);
  await db.query("INSERT INTO agent_messages(conversation_id,sequence,request_id,request_hash,role,content) SELECT $1,i,gen_random_uuid(),'fixture','user',jsonb_build_object('text','消息'||i) FROM generate_series(1,401) i",[id]);
  const store=createAgentStore({account,workspace,active:()=>true,api},true,true);
  assert.equal((await store.list()).at(-1).id,id);
  assert.deepEqual((await store.load(id)).messages.map(m=>m.sequence),Array.from({length:401},(_,i)=>i+1));
});

test('numbered local product references and unsummarized constraints reach the next model request',async()=>{
  const thread=newAgentThread();
  const products=[1,2,3].map(n=>({id:'id'+n,name:'同名商品',sku:'SKU'+n}));
  let outbound;
  const ctx={workspace:{name:'测试'},signal:new AbortController().signal,all:async()=>products,
    api:async(_,options)=>{outbound=options.body.parameters.messages;return {id:'task',state:'succeeded',cost:2,result:{text:'完成'}};}};
  await localAgentReply(ctx,thread,'查商品');
  assert.deepEqual(thread.products.map(p=>[p.id,p.ref]),products.map((p,i)=>[p.id,'商品'+(i+1)]));
  thread.messages=Array.from({length:24},(_,i)=>({sequence:i+1,role:i%2?'assistant':'user',
    content:{text:i===0?'保留货号 A1':i===2?'库存不超过 18':'消息'+(i+1),status:'complete'}}));
  await runTurn(ctx,thread,{turnId:'turn',user:{sequence:25,content:{text:'继续'}},model:{toolCalls:true},tools:{definitions:[]}});
  assert.match(outbound[0].content,/保留货号 A1/);assert.match(outbound[0].content,/库存不超过 18/);
  assert.match(outbound[0].content,/SKU3/);
});

test('stateless Responses carries original reasoning items and calls in order alongside their results',async()=>{
  const route={id:'fixture',model:'reasoner',protocol:'responses',reasoning:'native'};
  const user={role:'user',content:'查商品'};
  const tools=[{name:'search_products',description:'查商品',parameters:{type:'object'}}];
  const items=[{type:'reasoning',id:'rs_fixture',summary:[],encrypted_content:'opaque-fixture'},
    {type:'function_call',id:'fc_1',call_id:'c1',name:'search_products',arguments:'{}',status:'completed'}];
  const [,first]=textRequest(route,[user],{tools,reasoning:'auto'});
  assert.deepEqual(first.include,['reasoning.encrypted_content']);
  const output=await generateText(route,{capabilityId:'model.chat',parameters:{messages:[user],tools,reasoning:'auto'}},async()=>({status:'completed',output:items}));
  const messages=[user,{role:'assistant',content:output.text,toolCalls:output.toolCalls,responseItems:output.responseItems},
    {role:'tool',toolCallId:'c1',name:'search_products',content:'{}'}];
  validateChatConversation({messages,tools});
  const [,body]=textRequest(route,messages,{tools,reasoning:'auto'});
  assert.equal(body.store,false);assert.deepEqual(body.input.slice(1,-1),items);
  assert.equal(body.input.at(-1).type,'function_call_output');
});
