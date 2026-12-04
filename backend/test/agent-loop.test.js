import assert from 'node:assert/strict';
import test from 'node:test';
import { followTask } from '../../前端设计审查/live-agent-stream.js';
import { runTurn } from '../../前端设计审查/live-agent-loop.js';
import { agentSelectionKey, boundedAgentContent, createAgentStore } from '../../前端设计审查/live-agent-store.js';

const signal=new AbortController().signal;
const invocation={id:'lookup-1',name:'search_products',arguments:'{"query":"托特包"}'};
const user={sequence:1,content:{text:'我有哪些托特包？'}};
const thread={messages:[user],pictures:[],products:[],summaryThrough:0};
const agent={id:'fake-text',streamText:true,toolCalls:true,reasoning:'native',cost:2};
const sse=(messages)=>new Response(messages.map(({event,id,body})=>(id?'id: '+id+'\n':'')+'event: '+event+
  '\ndata: '+JSON.stringify(body)+'\n\n').join(''),{headers:{'content-type':'text/event-stream; charset=utf-8'}});
const succeeded=result=>sse([{event:'done',body:{state:'succeeded',result}}]);

test('SSE reconnects after the saved sequence and ignores replayed reasoning and text',async ()=>{
  const seen=[];
  const ctx={active:()=>true,api:async url=>{
    seen.push(url);
    return seen.length===1?sse([{event:'delta',id:1,body:{kind:'reasoning',text:'核对'}},{event:'reconnect',body:{after:1}}]):
      sse([{event:'delta',id:1,body:{kind:'reasoning',text:'核对'}},{event:'delta',id:2,body:{text:'已找到'}},
        {event:'done',body:{state:'succeeded',result:{text:'已找到'}}}]);
  }};
  const events=[];
  const complete=await followTask(ctx,'test-task',{signal,onEvent:event=>events.push(event)});
  assert.deepEqual(seen,['/v1/tasks/test-task/stream?after=0','/v1/tasks/test-task/stream?after=1']);
  assert.deepEqual(events.map(event=>[event.type,event.kind,event.text]),[
    ['delta','reasoning','核对'],['reconnect',undefined,undefined],['delta','text','已找到'],
  ]);
  assert.equal(complete.result.text,'已找到');
});

function loopFixture(results,perform) {
  const requests=[],visible=[];
  let transient=true;
  const ctx={workspace:{name:'合成店铺'},active:()=>true,signal,api:async(url,{method,body}={})=>{
    if (method==='POST') {
      requests.push(structuredClone(body));
      if(transient){transient=false;throw new Error('temporary network failure');}
      return {id:'step-'+requests.length,state:'queued',cost:2};
    }
    return succeeded(results.shift());
  }};
  const tools={definitions:[{name:'search_products',description:'Search',parameters:{type:'object'}}],perform};
  return {requests,visible,run:()=>runTurn(ctx,{...thread},{
    signal,turnId:'fixture-turn',user,model:agent,tools,onEvent:event=>visible.push(event),
  })};
}

test('a tool round reads first, feeds the result back, and retries a submission with the same key',async ()=>{
  const fixture=loopFixture([{text:'',toolCalls:[invocation]},{text:'找到了 1 件商品。'}],
    async call=>{
      assert.deepEqual(call,invocation);return {kind:'read',model:'{"count":1}',items:[{title:'合成托特包'}]};
    });
  const answer=await fixture.run();
  assert.equal(answer.text,'找到了 1 件商品。');
  assert.equal(answer.credits,4);
  assert.equal(answer.items[0].title,'合成托特包');
  assert.equal(fixture.requests[0].idempotencyKey,fixture.requests[1].idempotencyKey);
  assert.notEqual(fixture.requests[1].idempotencyKey,fixture.requests[2].idempotencyKey);
  const next=fixture.requests[2].parameters.messages;
  assert.deepEqual(next.at(-1),{role:'tool',toolCallId:'lookup-1',name:'search_products',content:'{"count":1}'});
  assert.deepEqual(next.at(-2).toolCalls,[invocation]);
});

test('resuming a read step reuses its original result and both already accepted model tasks',async()=>{
  const {agentStepKey}=await import('../../前端设计审查/live-agent-loop.js');
  const turnId='resumed-read';
  const [first,second,operation]=await Promise.all([0,1,'0/'+invocation.id].map(step=>agentStepKey(turnId,step)));
  const savedProduct={id:'original-product',ref:'商品1',sku:'ORIGINAL'};
  const result={kind:'read',model:'{"sku":"ORIGINAL"}',products:[savedProduct]};
  const tasks={[first]:{id:'one',state:'succeeded',cost:2,result:{toolCalls:[invocation]}},
    [second]:{id:'two',state:'succeeded',cost:2,result:{text:'继续使用原货号'}}};
  const defs=[{name:'search_products',description:'Search',parameters:{type:'object'}}];
  const restored={...thread,products:[],pictures:[]};
  const ctx={signal,workspace:{name:'测试'},api:async(url,options={})=>{
    assert.notEqual(options.method,'POST');
    if(url.startsWith('/v1/tasks?'))return {items:[tasks[new URLSearchParams(url.split('?')[1]).get('idempotencyKey')]]};
    if(url.endsWith('/inputs'))return {parameters:{messages:[{role:'user',content:'查商品'}],tools:defs}};
    assert.fail('Unexpected request '+url);
  }};
  const reply=await runTurn(ctx,restored,{turnId,user,model:agent,resume:true,readResults:{[operation]:result},
    tools:{definitions:defs,perform:()=>assert.fail('The completed lookup should not repeat')}});
  assert.equal(reply.text,'继续使用原货号');assert.equal(reply.credits,4);
  assert.deepEqual(restored.products,[savedProduct]);
});

test('a tool awaiting confirmation does not send a write request and repeated failures stay bounded',async ()=>{
  const confirmation=loopFixture([{toolCalls:[{...invocation,name:'generate_image'}]}],
    async()=>({kind:'write',card:{id:'fixture-card'},model:'{"status":"awaiting_confirmation"}'}));
  const proposed=await confirmation.run();
  assert.equal(proposed.cards.length,1);
  assert.equal(confirmation.requests.length,2);
  const exhausted=loopFixture(Array.from({length:5},(_,i)=>({toolCalls:[{...invocation,id:'lookup-'+i}]})),async()=>{
    throw new Error('工具无响应');
  });
  const limited=await exhausted.run();
  assert.match(limited.text,/5 个模型步骤/);
  assert.equal(limited.credits,10);
  assert.equal(exhausted.requests.length,6);
  assert.ok(exhausted.visible.some(event=>event.type==='tool' && event.phase==='failed'));
});

test('long replies fit the history byte budget without dropping saved operation IDs',()=>{
  const cards=[{id:'important-card',jobs:[{taskId:'job-1'}]}];
  const result=boundedAgentContent({text:'一'.repeat(35000),thinking:{reasoning:'案'.repeat(60000),steps:[]},cards});
  assert.ok(new TextEncoder().encode(JSON.stringify(result)).byteLength<64*1024);
  assert.deepEqual(result.cards,cards);
  assert.equal(boundedAgentContent({text:'x'.repeat(23999)+'🛍'}).text.isWellFormed(),true);
});

test('restoring sparse picture numbers and saving background card updates preserve the selected thread',async t=>{
  const saved=new Map();
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
    getItem:key=>saved.get(key) ?? null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key),
  }});
  t.after(()=>{
    if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor);
    else delete globalThis.sessionStorage;
  });
  const api=async (url,{method,body}={})=>{
    if(method==='PATCH')return {requestId:'first',role:'assistant',revision:1,content:body.content};
    const id=url.split('/').at(-1);
    return {conversation:{id},items:id==='a'?
      [{requestId:'first',role:'assistant',revision:0,content:{pictures:[{ref:'图2',id:'image-2',name:'陶瓷杯'}]}}]:[]};
  };
  const ctx={account:{id:'fixture-account'},workspace:{id:'fixture-workspace'},active:()=>true,api};
  const storage=createAgentStore(ctx,true);
  const old=await storage.load('a');
  assert.equal(old.pictures[0].ref,'图2');
  await storage.load('b');
  await storage.patch(old,old.messages[0],{text:'后台写回'});
  assert.equal(saved.get(agentSelectionKey(ctx)),'b');
});

test('ask and plan modes never enter commerce shortcuts or accept a tool result from a provider',async()=>{
  for(const mode of ['ask','plan']){
    let launches=0;
    const ctx={workspace:{name:'测试'},signal,api:async(url,{body}={})=>{
      assert.equal(url,'/v1/tasks');assert.equal(body.parameters.tools,undefined);launches++;
      assert.match(body.parameters.messages[0].content,mode==='plan'?/可审阅的执行计划/:/仅问答/);
      return {id:'model-task',state:'succeeded',result:{toolCalls:[invocation]}};
    }};
    await assert.rejects(runTurn(ctx,thread,{turnId:'mode-'+mode,user,mode,model:agent,tools:{
      definitions:[invocation],perform:()=>assert.fail('restricted modes cannot execute tool calls'),
    }}),/超出本轮权限/);
    assert.equal(launches,1);
  }
});
