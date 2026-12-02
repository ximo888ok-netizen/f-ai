import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { installModels } from '../src/models.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('the D option keeps the original request and first frame until the user submits a video', {
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout:180000,
}, async t=>{
  const jobs=[];
  const {page,origin,api,read}=await createStudioFixture(t,{configureProviders(providers){
    installModels(providers, [{id:'test-frame',name:'测试视频',model:'frame-model',protocol:'json-http',
      baseUrl:'http://localhost:4321',capabilities:['video.from-image'],
      mapping:{kind:'video',createPath:'render',outputPath:'url',outputFormat:'url',
        body:{params:{$from:'parameters'},refs:{$from:'assets'}}}}]);
    providers.get('model:test-frame').run=async task=>{
      jobs.push(task);
      return {type:'video',url:'https://media.example.test/tea.mp4'};
    };
  }});
  await api('PATCH','/v1/settings',{rememberConversations:true,syncAgentConversations:true});
  page.setDefaultTimeout(30000);
  await page.goto(origin+'/#chat/new',{waitUntil:'domcontentloaded',timeout:60000});
  await page.locator('.agent-composer').waitFor();
  assert.ok(await page.locator('.agent-title-orb').evaluate(svg=>svg.childElementCount>0));
  await page.locator('.composer-file').setInputFiles({name:'teapot.png',mimeType:'image/png',buffer:createCanvas(48,48).toBuffer('image/png')});
  await page.getByText('参考图已加入对话。',{exact:true}).waitFor();
  const brief='用这张茶壶图生成视频';
  await page.locator('#chatInput').fill(brief);
  await page.getByRole('button',{name:'发送消息',exact:true}).click();
  const picker=page.getByRole('dialog',{name:'选择视频创作方向'});
  await picker.locator('[data-direction="3"]').waitFor();
  assert.deepEqual(await picker.locator('[data-direction] b').allTextContents(),['A','B','C','D']);
  await picker.getByText(/当前可用：.*首帧图生成/).waitFor();
  assert.deepEqual(jobs,[]);
  await page.keyboard.press('Escape');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'选择视频创作方向',exact:true}).click();
  await picker.getByRole('button',{name:'自己填写',exact:true}).click();
  const note='镜头平视，绕茶壶缓慢推进，最后定格在壶嘴。';
  await picker.getByRole('textbox',{name:'你的创作方向'}).fill(note);
  await picker.getByRole('button',{name:'使用这个方向'}).click();
  await page.waitForURL(/#desk\/video\/prompt\//);
  const form=page.locator('[data-form="video-prompt"]');
  const prompt=form.locator('textarea[name=prompt]');
  await prompt.waitFor({state:'visible'});
  assert.equal(await prompt.inputValue(),brief+'\n'+note);
  assert.equal(await page.locator('#main textarea:visible').count(),1);
  await form.locator('[data-video-asset]').getByText('teapot.png').waitFor();
  assert.equal(await form.locator('[name=inputType]:checked').inputValue(),'frame');
  assert.equal((await read('/v1/tasks?limit=20')).items.filter(task=>task.capabilityId.startsWith('video.')).length,0);
  const [submitted]=await Promise.all([page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname==='/v1/tasks'),
    form.getByRole('button',{name:'生成视频',exact:true}).click()]);
  const body=submitted.postDataJSON();
  assert.equal(body.capabilityId,'video.from-image');
  assert.equal(body.parameters.prompt,brief+'\n'+note);
  assert.equal(body.parameters.assetIds.length,1);
  const response=await submitted.response();
  assert.equal(response.status(),202,await response.text());
  const task=await response.json();
  await page.waitForURL(url=>url.hash==='#tasks/'+task.id);
  await t.waitFor(async()=>assert.equal((await read('/v1/tasks/'+task.id)).state,'succeeded'),{timeout:30000});
  assert.equal(jobs.length,1);
});
