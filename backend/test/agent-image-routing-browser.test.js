import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {registerStudio} from '../src/studio.js';
import {catalog} from '../src/catalog.js';
import {createProviders,providerFor} from '../src/providers.js';
import {installModels} from '../src/models.js';
import {createAgentTools} from '../../前端设计审查/live-agent-actions.js';
const req=createRequire(import.meta.url);
const id='qwen-card-test';
const options={skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:60000};
test('Qwen allows four independent outputs while disallowing four references per output',options,async t=>{
  const app=req('fastify')();
  registerStudio(app);
  app.get('/review-view',(_,reply)=>reply.type('text/html').send('<!doctype html><body></body>'));
  const origin=await app.listen({port:0,host:'127.0.0.1'});
  const browser=await req(process.env.FAI_TEST_PLAYWRIGHT_PATH).chromium.launch();
  t.after(async()=>{await browser.close();await app.close();});
  const page=await browser.newPage();
  await page.goto(origin+'/review-view');
  await page.evaluate(async id=>{
    const {mountAgentToolCard}=await import('/studio/live-agent-tool-ui.js');
    const ctx={workspace:{id:'w'},account:{id:'a'},active:()=>true,signal:new AbortController().signal,
      api:async url=>{
        if(url==='/v1/plugins')return {items:[{id:'image',capabilities:[{id:'image.main-image',available:true,cost:2}]}]};
        if(url==='/v1/credits/wallet')return {available:400};
        if(url.startsWith('/v1/models'))return {items:[{id,model:'qwen-image-3.0',preferred:true}]};
        return new Response('',{status:404});
      }};
    for(const [count,refs] of [[4,0],[1,4]]){
      const parent=document.body.appendChild(document.createElement('div'));
      parent.id='case'+count;
      mountAgentToolCard(parent,{ctx,tools:{},card:{id:crypto.randomUUID(),status:'pending',name:'generate_image',args:{prompt:'商品照',count,platform:'通用/其他',imageType:'营销图',size:'1024x1024'},references:Array.from({length:refs},(_,i)=>({id:'pic-'+i,ref:'图'+(i+1),name:'合成素材'}))},change:async()=>{}});
    }
  },id);
  await page.getByText('此模型最多接受 3 张参考图，请减少参考图或选择其他模型。').waitFor();
  await page.waitForFunction(()=>!document.querySelector('#case4 [data-tool-action=confirm]').disabled);
  assert.equal(await page.locator('#case1 [data-tool-action=confirm]').isDisabled(),true);
  const calls=[];
  const model=installModels(createProviders(),[{id,protocol:'qwen-image',model:'qwen-image-3.0',baseUrl:'https://fixture.example.test/v1',keyEnv:'SYNTHETIC'}],{SYNTHETIC:'local-test'}).get('model:'+id);
  const capability=catalog.get('image.main-image');
  assert.throws(()=>model.validate(capability,{prompt:'合成',assetIds:['a','b','c','d']}),/三张/);
  const ops=createAgentTools({active:()=>true,api:async(url,{body})=>{calls.push(body);return {id:'task'+calls.length,state:'queued'};}},{pictures:[],products:[]});
  const {card}=await ops.perform({id:'test',name:'generate_image',arguments:JSON.stringify({prompt:'商品照',count:4})});
  await ops.confirm(card,{modelId:id,save:async patch=>Object.assign(card,patch)});
  assert.equal(calls.length,4);
  for(const call of calls)model.validate(capability,call.parameters);
});
test('image card uses the available workspace gateway when there is no named image model',options,async t=>{
  const cap=catalog.get('image.main-image');
  assert.equal(providerFor(new Map([['gateway',{supports:c=>c.id===cap.id}]]),cap), 'gateway');
  const app=req('fastify')();
  registerStudio(app);
  app.get('/review-view',(_,reply)=>reply.type('text/html').send('<!doctype html><body></body>'));
  const origin=await app.listen({port:0,host:'127.0.0.1'});
  const browser=await req(process.env.FAI_TEST_PLAYWRIGHT_PATH).chromium.launch();
  t.after(async()=>{await browser.close();await app.close();});
  const page=await browser.newPage();
  await page.goto(origin+'/review-view');
  await page.evaluate(async()=>{
    const {mountAgentToolCard}=await import('/studio/live-agent-tool-ui.js');
    const ctx={workspace:{id:'gw'},account:{id:'a'},active:()=>true,signal:new AbortController().signal,
      api:async url=>{
        if(url==='/v1/plugins')return {items:[{id:'image',capabilities:[{id:'image.main-image',available:true,cost:2}]}]};
        if(url==='/v1/credits/wallet')return {available:400};
        if(url.startsWith('/v1/models'))return {items:[]};
      }};
    mountAgentToolCard(document.body,{ctx,tools:{},card:{id:crypto.randomUUID(),status:'pending',name:'generate_image',args:{prompt:'商品照',count:1,platform:'通用/其他',imageType:'营销图',size:'1024x1024'},references:[]},change:async()=>{}});
  });
  await page.waitForFunction(()=>document.querySelector('[data-tool-model]')?.selectedOptions[0]?.textContent.includes('工作区网关'));
  assert.equal(await page.getByRole('button',{name:'生成',exact:true}).isEnabled(),true);
  const calls=[];
  const ops=createAgentTools({active:()=>true,api:async(_,options)=>{calls.push(options.body);return {id:'gateway-task',state:'queued'};}},{pictures:[],products:[]});
  const {card}=await ops.perform({id:'gateway',name:'generate_image',arguments:JSON.stringify({prompt:'商品照',count:1})});
  await ops.confirm(card,{modelId:await page.locator('[data-tool-model]').inputValue(),save:async patch=>Object.assign(card,patch)});
  assert.equal(calls.length,1);
  assert.equal(calls[0].capabilityId,'image.main-image');
  assert.equal(Object.hasOwn(calls[0],'modelId'),false);
});
