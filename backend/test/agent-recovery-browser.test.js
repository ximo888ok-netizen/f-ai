import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {textRequest} from '../src/model-text.js';
import {createStudioFixture} from '../test-support/ui-actions.js';

const opts={skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:180000};
const root='/v1/agent/conversations';

async function waitFor(read,done){
  for(let i=0;i<200;i++){
    const value=await read();
    if(done(value))return value;
    await sleep(100);
  }
  throw new Error('The expected saved state did not arrive');
}

test('reload recovers an accepted tool step after a lost task checkpoint and foreground timeout, with one charge',opts,async t=>{
  let release,calls=0;
  const gate=new Promise(resolve=>{release=resolve;});
  t.after(release);
  const f=await createStudioFixture(t,{configureProviders(providers){
    providers.set('model:recovery',{info:{id:'recovery',model:'recovery',kind:'text',protocol:'chat-completions',
      capabilities:['model.chat'],streamText:true,toolCalls:true,reasoning:'off'},supports:c=>c.id==='model.chat',
      async streamText(_,write){calls++;await write(1,'已接单','text');await gate;
        return {type:'text',text:'请确认',toolCalls:[{id:'save-pref',name:'remember',arguments:JSON.stringify({scope:'personal',content:'回测偏好'})}]};}});
  }});
  const {page,api,read,origin}=f;
  await api('PATCH','/v1/settings',{rememberConversations:true,syncAgentConversations:true});
  await page.addInitScript(()=>{
    const native=AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout=ms=>{
      if(ms!==360000)return native(ms);
      const clock=new AbortController();
      window.expireAgentWait=()=>{const expired=native(1);expired.addEventListener('abort',()=>clock.abort(expired.reason),{once:true});};
      return clock.signal;
    };
  });
  let loseCheckpoint=true,lost=0,ackLost=false;
  await page.route(/\/v1\/agent\/conversations\/[^/]+\/messages\/[^/?]+$/,async route=>{
    if(route.request().method()==='PATCH' && route.request().postDataJSON()?.content?.taskId){
      if(loseCheckpoint){lost++;return route.abort('connectionreset');}
      if(!ackLost){
        ackLost=true;const written=await route.fetch();assert.equal(written.status(),200);await written.dispose();
        return route.abort('connectionreset');
      }
    }
    return route.continue();
  });
  await page.goto(origin+'/#chat/new');
  await page.locator('.composer-model').getByText('recovery').waitFor();
  await page.locator('#chatInput').fill('请记住回测偏好');
  await page.getByRole('button',{name:'发送消息',exact:true}).click();
  await page.locator('.agent-log').getByText('已接单',{exact:true}).waitFor();
  const endpoint=root+'/'+(await read(root)).items[0].id;
  const assistant=async()=>(await read(endpoint)).items.findLast(m=>m.role==='assistant').content;
  assert.ok(lost);assert.equal((await assistant()).taskId,undefined);assert.ok((await assistant()).turnId);
  const resume=page.getByRole('button',{name:'继续接收',exact:true});
  loseCheckpoint=false;
  await page.reload({waitUntil:'commit'});
  await resume.click();
  await waitFor(assistant,m=>Boolean(m.taskId));
  await page.evaluate(()=>window.expireAgentWait());
  await resume.waitFor();
  assert.equal((await assistant()).status,'running');
  const id=(await assistant()).taskId;
  assert.equal((await read('/v1/tasks/'+id)).state,'running');
  await page.reload({waitUntil:'commit'});
  release();
  await waitFor(()=>read('/v1/tasks/'+id),task=>task.state==='succeeded');
  await resume.click();
  const card=page.locator('.agent-tool-card');
  await card.getByRole('button',{name:'记住',exact:true}).waitFor();
  assert.equal((await assistant()).status,'complete');
  assert.equal((await read('/v1/memory?scope=personal')).items.length,0);
  assert.equal(calls,1);assert.equal(ackLost,true);
  assert.equal((await read('/v1/tasks')).items.filter(task=>task.capabilityId==='model.chat').length,1);
  assert.equal((await read('/v1/credits/wallet')).available,498);
  let dropped=false;
  await page.route('**/v1/memory',async route=>{
    if(!dropped && route.request().method()==='POST'){
      dropped=true;const written=await route.fetch();assert.equal(written.status(),201);await written.dispose();
      return route.abort('connectionreset');
    }
    return route.continue();
  });
  await card.getByRole('button',{name:'记住',exact:true}).click();
  await card.getByRole('button',{name:'重试',exact:true}).waitFor();
  const first=(await read('/v1/memory?scope=personal')).items;
  assert.equal(first.length,1);
  await page.reload({waitUntil:'commit'});
  await card.getByRole('button',{name:'重试',exact:true}).click();
  await card.getByRole('button',{name:'撤销',exact:true}).waitFor();
  assert.deepEqual((await read('/v1/memory?scope=personal')).items,first);
  await card.getByRole('button',{name:'撤销',exact:true}).click();
  await waitFor(()=>read('/v1/memory?scope=personal'),v=>!v.items.length);
  const replay=await f.app.inject({method:'POST',url:'/v1/memory',headers:{authorization:'Bearer '+f.session.token,'x-workspace-id':f.workspace},
    payload:{requestId:first[0].id,scope:'personal',content:'回测偏好'}});
  assert.equal(replay.statusCode,410);
});

test('legacy conversations and unsent text survive refresh locally, isolated from a second tab',opts,async t=>{
  const {page,origin,api,read,session,workspace}=await createStudioFixture(t);
  const key='fai.agent.home.v1:'+session.account.id+':'+workspace;
  await page.goto(origin+'/#chat');
  await page.locator('#chatInput').waitFor();
  await page.evaluate(key=>{
    sessionStorage.setItem(key,JSON.stringify({messages:[{role:'user',text:'升级前对话'}],input:'升级前草稿'}));
    sessionStorage.setItem(key+':history',JSON.stringify([{messages:[{role:'user',text:'上次归档'}],cover:{id:crypto.randomUUID(),width:800,height:800,image:{id:crypto.randomUUID(),name:'待确认的旧主图'}}}]));
  },key);
  await page.reload({waitUntil:'commit'});
  await page.locator('.agent-log').getByText('升级前对话',{exact:true}).waitFor();
  const input=page.locator('#chatInput');
  assert.equal(await input.inputValue(),'升级前草稿');
  await input.fill('本次未发送');
  await page.reload({waitUntil:'commit'});
  await page.locator('.agent-log').getByText('升级前对话',{exact:true}).waitFor();
  assert.equal(await input.inputValue(),'本次未发送');
  await page.locator('.agent-history').selectOption({label:'上次归档'});
  await page.locator('.agent-log').getByText('上次归档',{exact:true}).waitFor();
  await page.locator('.agent-tool-card').getByRole('button',{name:'保存图片',exact:true}).waitFor();
  const separate=await page.context().newPage();
  await separate.goto(origin+'/#chat');await separate.locator('#chatInput').waitFor();
  assert.equal(await separate.locator('.agent-log article').count(),0);
  assert.equal((await read(root)).items.length,0);
  await api('PATCH','/v1/settings',{rememberConversations:true,syncAgentConversations:true});
  await api('POST',root,{id:randomUUID(),title:'待清理的账号对话'});
  await api('PATCH','/v1/settings',{syncAgentConversations:false});
  await page.goto(origin+'/#settings');
  await page.getByRole('link',{name:'管理账号对话记录'}).click();
  const remove=page.getByRole('button',{name:'删除所选对话',exact:true});
  await remove.click();
  await page.getByRole('dialog').getByRole('button',{name:'取消',exact:true}).click();
  assert.equal((await read(root)).items.length,1);
  await remove.click();
  await page.getByRole('dialog').getByRole('button',{name:'删除对话',exact:true}).click();
  await page.getByText('本工作区暂无已同步的对话。',{exact:true}).waitFor();
  assert.equal((await read(root)).items.length,0);
  await page.goto(origin+'/#chat');
  await page.locator('.agent-log').getByText('上次归档',{exact:true}).waitFor();
});

test('configuring a new Claude preset through the settings form retains native reasoning and vision',opts, async t=>{
  const stateDir=await mkdtemp(join(tmpdir(),'fai-agent-preset-'));
  t.after(()=>rm(stateDir,{recursive:true,force:true}));
  const {page, origin, read}=await createStudioFixture(t,{stateDir});
  const timeout={timeout:40000};
  const prefs=await read('/v1/settings');
  assert.equal(prefs.runtimeModelSettings,true);
  const catalog=await read('/v1/settings/model-configs');
  assert.ok(catalog.presets.some(p=>p.id==='claude-chat'));
  await page.goto(origin+'/#settings/models',{waitUntil:'domcontentloaded'});
  const selector = page.locator('[data-model-settings-host] select[name=preset]');
  await selector.waitFor(timeout);
  await selector.selectOption('claude-chat');
  const form = page.locator('[data-form=runtime-model]');
  await form.locator('[name=apiKey]').fill('synthetic-inactive-review');
  await form.locator('[name=enabled]').uncheck();
  const received = page.waitForResponse(r => r.request().method()==='PUT' && r.url().endsWith('/model-configs/claude-chat'), timeout);
  await form.locator('button[type=submit],button:not([type])').last().click();
  const response = await received;
  assert.equal(response.ok(), true);
  const settings = await read('/v1/settings/model-configs');
  const chosen = settings.presets.find(v => v.id === 'claude-chat');
  const saved = settings.items.find(v => v.id === 'claude-chat');
  assert.deepEqual([chosen.vision, chosen.reasoning, saved.vision, saved.reasoning], [true, 'native', true, 'native']);
  const [,body]=textRequest(saved,[{role:'user',content:[{type:'image',mediaType:'image/png',dataBase64:'iVBORw0KGgo='}]}],{reasoning:'auto'});
  assert.equal(body.thinking.type,'enabled');assert.equal(body.messages[0].content[0].source.media_type,'image/png');
});
