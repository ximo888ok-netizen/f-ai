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
          return {type:'text',text:'待确认生图。',toolCalls:[{id:'make-image',name:'generate_image',arguments:JSON.stringify({
            prompt:'给测试托特包拍白底商品正视图',imageType:'白底图',platform:'淘宝/天猫',size:'1024x1024',count:2,referenceImages:[],
          })}]};
        }
        if(question.includes('最近失败任务')){
          await write(2,'当前测试会话可以继续提问。','text');
          return {type:'text',text:'当前测试会话可以继续提问。'};
        }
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
      async run(task,payload){events.push(payload.parameters.prompt);return new GeneratedFile(image,'image/png');},
    });
  }});
  const {page,origin,api,read}=fixture;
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
  assert.equal(await heading.locator('svg > *').count()>0,true);
  await log.getByText('到测试托特包。',{exact:false}).waitFor();
  await heading.click();
  await answer().locator('.agent-thinking-body').getByText(/检索商品/).waitFor();
  assert.ok(await log.getByRole('link',{name:/在商品列表中查看全部/}).count());
  assert.equal(await answer().locator('[data-agent-cost]').innerText(),'本轮消耗 4 积分');

  await send('给第一款做两张白底主图');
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
  await read(conversation).then(async ({items})=>{
    assert.equal(items.length,1);
    const result=await read(conversation+'/'+items[0].id);
    assert.ok(result.items.some(entry=>entry.role==='assistant' && entry.content.cards?.[0]?.jobs?.length===2));
  });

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
