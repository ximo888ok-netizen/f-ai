import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { createCanvas } from '@napi-rs/canvas';
import { GeneratedFile } from '../src/model-file.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const opts={skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:160000};
const conversation='/v1/agent/conversations';

test('new task streams reasoning and commerce results, confirms image writes, and restores the session',opts,async t=>{
  const events=[],assistantCalls=[];
  const image=createCanvas(1024,1024).toBuffer('image/png');
  const cdn='https://assets.example.test/tote.png?temporary=test';
  const originalFetch=globalThis.fetch;
  let downloads=0;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(String(url)!==cdn)return originalFetch(url,options);
    downloads++;assert.equal(options.redirect,'error');assert.deepEqual(options.headers,{});
    return new Response(image,{headers:{'content-type':'image/png'}});
  });
  const fixture=await createStudioFixture(t,{configureProviders(providers){
    providers.set('model:agent-fixture',{info:{id:'agent-fixture',name:'Synthetic',model:'synthetic-agent-text',
      protocol:'chat-completions',kind:'text',capabilities:['model.chat'],streamText:true,toolCalls:true,vision:true,reasoning:'native'},
      supports:capability=>capability.id==='model.chat',
      async streamText(payload,write) {
        const messages=payload.parameters.messages;
        const last=messages.at(-1);
        assistantCalls.push(messages);
        const question=typeof last.content==='string'?last.content:last.content[0].text;
        await write(1,'先核对测试资料。','reasoning');
        if(last.role==='tool'){
          await write(2,'**已查询**到测试托特包。','text');
          return {type:'text',text:'**已查询**到测试托特包。'};
        }
        if(question.includes('找托特包')){
          return {type:'text',text:'',toolCalls:[{id:'lookup-tote',name:'search_products',arguments:'{"query":"托特包","limit":5}'}]};
        }
        if(question.includes('两张白底')){
          return {type:'text',text:'',toolCalls:[{id:'image-directions',name:'suggest_media_directions',arguments:JSON.stringify({
            kind:'image',labels:['托特包正面','提手细节','侧面轮廓'],
            directions:['给测试托特包拍白底商品正视图','白底展示托特包的提手细节','白底展示托特包的侧面轮廓'],
          })}]};
        }
        if(question.includes('最近失败任务')){
          await write(2,'当前测试会话可以继续提问。','text');
          return {type:'text',text:'当前测试会话可以继续提问。'};
        }
        if(question.includes('断线续接演示')){
          await write(2,'已经收到第一段。','text');
          await sleep(1200);
          await write(3,'同一条回复已接续。','text');
          return {type:'text',text:'已经收到第一段。同一条回复已接续。'};
        }
        if(question.includes('裁图演示'))return {type:'text',text:'待确认裁图。',toolCalls:[
          {id:'crop-image',name:'resize_image',arguments:JSON.stringify({image:'图1',width:400,height:320})}
        ]};
        if(question.includes('记忆演示'))return {type:'text',text:'待确认记忆。',toolCalls:[
          {id:'save-memory',name:'remember',arguments:JSON.stringify({scope:'personal',content:'演示工作区优先白底主图'})}
        ]};
        if(question.includes('停止演示')){
          await write(2,'先显示一段。','text');
          await sleep(2000);
          await write(3,'后续任务记录。','text');
          return {type:'text',text:'先显示一段。后续任务记录。'};
        }
        const reply=Array.isArray(last.content)?'我收到了实际的图片。':'新的临时对话。';
        await write(2,reply,'text');
        return {type:'text',text:reply};
      },
    });
    providers.set('model:image-fixture',{info:{id:'image-fixture',name:'Fixture image',model:'synthetic-image',
      protocol:'openai-images',kind:'image',capabilities:['image.main-image'],streamText:false},
      supports:capability=>capability.id==='image.main-image',
      async run(task,payload){events.push(payload.parameters.prompt);return events.length===2?{type:'image',url:cdn}:new GeneratedFile(image,'image/png');},
    });
  }});
  const {page,origin,api,read}=fixture;
  await api('PATCH','/v1/settings',{rememberConversations:true,syncAgentConversations:true});
  assert.ok((await read('/v1/models?capabilityId=image.main-image')).items.some(model=>model.id==='image-fixture'));
  assert.ok((await read('/v1/plugins')).items.find(plugin=>plugin.id==='image').capabilities.some(capability=>
    capability.id==='image.main-image' && capability.available));
  await api('POST','/v1/studio/products',{name:'合成托特包',sku:'AGENT-TEST-BAG',description:'测试规格'});
  const upload=await api('POST','/v1/assets',{name:'test-tote.png',mediaType:'image/png',source:'本机测试',purpose:'合成图片',dataBase64:image.toString('base64')});
  await page.goto(origin+'/#chat/new',{waitUntil:'domcontentloaded',timeout:60000});
  await page.locator('.agent-composer').waitFor({timeout:30000});
  await page.locator('.composer-model').getByText('synthetic-agent-text').waitFor();
  const input=page.locator('#chatInput');
  const log=page.locator('.agent-log');
  const answer=()=>log.locator('.from-agent').last();
  async function send(value) {
    await input.fill(value);
    await page.getByRole('button',{name:'发送消息',exact:true}).click();
  }
  await send('找托特包');
  const heading=answer().locator('.agent-thinking-head');
  await heading.waitFor();
  assert.equal(await heading.getAttribute('aria-expanded'),'false');
  await log.getByText('到测试托特包。',{exact:false}).waitFor();
  await heading.click();
  await answer().locator('.agent-thinking-body').getByText(/检索商品/).waitFor();
  assert.ok(await log.getByRole('link',{name:/在商品列表中查看全部/}).count());
  assert.equal(await answer().locator('[data-agent-cost]').innerText(),'本轮消耗 4 积分');

  await send('给第一款做两张白底主图');
  const choices=page.getByRole('dialog',{name:'选择图片创作方向'});
  await choices.getByRole('button',{name:/托特包正面/}).waitFor();
  assert.equal(events.length,0);
  await choices.getByRole('button',{name:/托特包正面/}).click();
  const card=page.locator('.agent-tool-card').filter({hasText:'生成商品图'});
  try {await card.getByRole('button',{name:'生成',exact:true}).waitFor();}
  catch(error){t.diagnostic(await log.innerText());t.diagnostic(await page.locator('.agent-status').innerText());throw error;}
  assert.equal(events.length,0);
  await send('现在能查最近失败任务吗');
  await log.getByText('当前测试会话可以继续提问。',{exact:true}).waitFor();
  assert.equal(events.length,0);
  try {await card.getByRole('button',{name:'生成',exact:true}).click();}
  catch(error){t.diagnostic(await card.innerText());throw error;}
  await card.getByRole('link',{name:'查看成品',exact:true}).nth(1).waitFor({timeout:30000});
  assert.equal(events.length,2);
  const {items:threads}=await read(conversation);
  assert.equal(threads.length,1);
  const threadPath=conversation+'/'+threads[0].id;
  const {items:messages}=await read(threadPath);
  const imageJobs=messages.find(entry=>entry.content.cards?.[0]?.jobs?.length===2).content.cards[0].jobs;
  const firstImage=imageJobs[0].picture;
  await card.getByRole('button',{name:'用作草稿主图',exact:true}).first().click();
  const draft=page.locator('.agent-tool-card').filter({hasText:'新建商品草稿'});
  await draft.getByLabel('草稿标题').fill('合成托特包确认草稿');
  const drafts='/v1/studio/pinduoduo-drafts';
  assert.equal((await read(drafts)).items.length,0);
  await draft.getByRole('button',{name:'保存草稿',exact:true}).click();
  await draft.getByRole('link',{name:'合成托特包确认草稿',exact:true}).waitFor();
  const {items:savedDrafts}=await read(drafts);
  assert.equal(savedDrafts.length,1);
  const savedDraft=await read(drafts+'/'+savedDrafts[0].id);
  assert.deepEqual(savedDraft.images,[{role:'main',assetId:firstImage.id}]);

  const filled=await api('PUT',drafts+'/'+savedDraft.id,{revision:savedDraft.revision,title:savedDraft.title,sku:'KEEP-SKU',priceMinor:1699,stock:18,
    images:[...savedDraft.images,{role:'detail',assetId:upload.id}],variants:[{specification:'蓝色',sku:'BLUE',stock:3}]});
  assert.equal(downloads,1);
  const archived=await api('POST','/v1/tasks/'+imageJobs[1].taskId+'/image-asset');
  assert.ok(archived.assetId);assert.equal(downloads,1);
  await card.getByRole('button',{name:'用作草稿主图',exact:true}).nth(1).click();
  const replace=page.locator('.agent-tool-card').filter({hasText:'新建商品草稿'}).last();
  await replace.getByLabel('保存到').selectOption(filled.id);
  assert.equal((await read(drafts+'/'+filled.id)).revision,filled.revision);
  await replace.getByRole('button',{name:'保存草稿',exact:true}).click();
  await replace.getByText('已更新指定草稿的主图。',{exact:true}).waitFor();
  const updated=await read(drafts+'/'+filled.id);
  assert.deepEqual(updated.images,[{role:'main',assetId:imageJobs[1].picture.id},{role:'detail',assetId:upload.id}]);
  const replayed=await api('PATCH',drafts+'/'+filled.id+'/main-image',{revision:filled.revision,assetId:imageJobs[1].picture.id});
  assert.equal(replayed.revision,updated.revision);
  const stale=await fixture.app.inject({method:'PATCH',url:drafts+'/'+filled.id+'/main-image',
    headers:{authorization:'Bearer '+fixture.session.token,'x-workspace-id':fixture.workspace},payload:{revision:filled.revision,assetId:upload.id}});
  assert.equal(stale.statusCode,409);assert.equal(stale.json().error.code,'DRAFT_CHANGED');
  assert.deepEqual((await read(drafts+'/'+filled.id)).images,updated.images);
  assert.deepEqual(updated.variants,filled.variants);
  assert.deepEqual([updated.title,updated.sku,updated.priceMinor,updated.stock],[filled.title,'KEEP-SKU',1699,18]);
  assert.equal((await read(drafts)).items.length,1);
  await send('裁图演示');
  const crop=page.locator('.agent-tool-card').filter({hasText:'调整图片尺寸'});
  await crop.getByRole('button',{name:'保存图片',exact:true}).waitFor();
  const originalFiles=(await read('/v1/assets')).items.length;
  await crop.getByRole('button',{name:'保存图片',exact:true}).click();
  await crop.getByText(/图片已保存：图/).waitFor();
  assert.equal((await read('/v1/assets')).items.length,originalFiles+1);

  await send('记忆演示');
  const memory=page.locator('.agent-tool-card').filter({hasText:'保存记忆'});
  const preference='演示工作区优先白底主图';
  await memory.getByText(preference,{exact:false}).waitFor();
  assert.ok(!(await read('/v1/memory?scope=personal')).items.some(item=>item.content===preference));
  await memory.getByRole('button',{name:'记住',exact:true}).click();
  await memory.getByRole('button',{name:'撤销',exact:false}).waitFor();
  assert.ok((await read('/v1/memory?scope=personal')).items.some(item=>item.content===preference));

  const cursors=[];
  const streams=/\/v1\/tasks\/[^/]+\/stream\?after=/;
  await page.route(streams,async route=>{
    const cursor=new URL(route.request().url()).searchParams.get('after');
    cursors.push(cursor);
    if(cursors.length!==1)return route.continue();
    await route.fulfill({headers:{'content-type':'text/event-stream'},body:
      'id: 1\nevent: delta\ndata: {"kind":"reasoning","text":"先核对测试资料。"}\n\n'+
      'id: 2\nevent: delta\ndata: {"kind":"text","text":"已经收到第一段。"}\n\n'});
  });
  await send('断线续接演示');
  await log.getByText('已经收到第一段。同一条回复已接续。',{exact:true}).waitFor();
  assert.deepEqual(cursors.slice(0,2),['0','2']);
  assert.equal(assistantCalls.filter(messages=>messages.at(-1)?.content==='断线续接演示').length,1);
  await page.unroute(streams);

  await page.reload();
  await card.getByRole('link',{name:'查看成品',exact:true}).nth(1).waitFor({timeout:30000});
  assert.equal(events.length,2);
  await page.emulateMedia({reducedMotion:'reduce'});
  await log.locator('.agent-thinking-head').first().waitFor();
  assert.equal(await log.locator('.agent-thinking-head').evaluateAll(nodes=>nodes.every(node=>node.getAttribute('aria-expanded')==='false')),true);
  await page.locator('.composer-file').setInputFiles({name:upload.name,mimeType:'image/png',buffer:image});
  await page.locator('.composer-references').getByText(/test-tote/).waitFor();
  await send('请检查这个图片');
  await log.getByText('我收到了实际的图片。',{exact:true}).waitFor();
  assert.ok(assistantCalls.at(-1).at(-1).content.some(part=>part.type==='image'));
  await send('停止演示');
  await log.getByText('先显示一段。',{exact:true}).waitFor();
  await page.getByRole('button',{name:'停止',exact:true}).click();
  await page.locator('.agent-status').getByText(/已停止接收/).waitFor();
  assert.equal(await log.getByText('先显示一段。',{exact:true}).count(),1);
  await page.setViewportSize({width:620,height:780});
  assert.equal(await page.locator('#chatStage').evaluate(node=>node.scrollWidth<=node.clientWidth+4),true);

  const before=(await read(conversation)).items.length;
  await api('PATCH','/v1/settings',{rememberConversations:false});
  await page.reload();
  await page.locator('#chatInput').waitFor();
  await send('临时草稿');
  await log.getByText('新的临时对话。',{exact:true}).waitFor();
  assert.equal((await read(conversation)).items.length,before);
  await page.reload();
  await page.locator('#chatInput').waitFor();
  assert.equal(await log.locator('article').count(),0);
});
