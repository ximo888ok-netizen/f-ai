import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { createStudioFixture } from '../test-support/ui-actions.js';

const options={skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:160000};

test('production desks have one brief and home runs media skills only through its context picker',options,async t=>{
  const {page,open,read}=await createStudioFixture(t);
  await open('chat/new','.agent-home');
  const view=page.locator('.agent-home'),add=view.getByRole('button',{name:'添加上下文',exact:true});
  assert.equal(await view.locator('.agent-bar-end [data-image-skill-call],.agent-bar-end [data-video-skill-call]').count(),0);
  const input=view.locator('textarea').first();
  await input.fill('保留这一条商品拍摄要求');
  for(const [kind,label] of [['image','图片'],['video','视频']]){
    await add.press('Enter');
    const picker=view.locator('#composer-context');
    await picker.getByRole('button',{name:'技能',exact:true}).press('Enter');
    await picker.getByRole('button',{name:'商品'+label+'技能',exact:true}).press('Enter');
    const dialog=page.getByRole('dialog',{name:'调用'+label+'技能'});
    await dialog.locator('[data-select]').first().waitFor();
    assert.equal(await dialog.locator('[data-select]').count(),(await read('/v1/media-skills/'+kind)).items.length);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    assert.equal(await input.inputValue(),'保留这一条商品拍摄要求');
    assert.ok(await add.evaluate(el=>document.activeElement===el));
  }
  assert.equal((await read('/v1/tasks')).items.length,0);
  for(const [route,selector] of [
    ['desk/image','.quick-image-form'],['desk/image/advanced','.quick-image-form'],['desk/image/agent','.quick-image-form'],
    ['desk/video/prompt','.video-composer'],['desk/video/quick','.video-quick-form'],['desk/video/director','.video-quick-form']]){
    const form=page.locator(selector);
    await open(route,form);
    assert.equal(await page.locator('#main [data-dual-prompt],#main [data-dual-next]').count(),0);
    assert.equal(await page.locator('#main textarea:visible:not([readonly])').count(),1,route);
    assert.equal(await page.locator('#main [data-image-skill-call],#main [data-video-skill-call]').count(),1,route);
    const note=form.locator('textarea[name=notes], textarea[name=prompt]');
    await note.fill('只编辑本模式的原生输入');
    const guide=form.locator('[data-production-guide]');
    assert.equal(await guide.getAttribute('open'),null);
    await guide.locator('summary').click();
    assert.equal(await guide.locator('[type=submit]').count(),0);
    const chip=guide.locator('[data-phrase]').first();
    await chip.click();
    const amended='只编辑本模式的原生输入；'+await chip.getAttribute('data-phrase');
    assert.equal(await note.inputValue(),amended);
    await chip.click();
    assert.equal(await note.inputValue(),amended);
  }
});

test('assistant starter buttons, attachment picker, crop and explicit draft confirmation',options,async t=>{
  const {page,open,act,read}=await createStudioFixture(t);
  await open('chat/new','.agent-starters');
  const fresh=async()=>{await page.locator('.agent-new').click();await page.locator('.agent-starters').waitFor();};
  const prompt=value=>page.locator('[data-prompt="'+value+'"]:visible');
  await act('助手：查商品',prompt('查看我的商品'),{method:'GET',path:'/v1/studio/products'});
  await page.locator('.agent-log').getByText(/当前工作区有 0 个商品/).waitFor();
  await fresh();
  await act('助手：最近任务',prompt('查看最近任务'),{method:'GET',path:'/v1/tasks'});
  await page.locator('.agent-log').getByText(/没有符合条件的任务/).waitFor();
  await fresh();
  assert.equal(await page.getByRole('button',{name:'访问范围',exact:true}).count(),0);
  await page.locator('.composer-model').click();
  await page.locator('#composer-models').getByText('当前工作区尚未启用对话模型。').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.composer-add').click();
  await page.getByRole('button',{name:'@引用文件',exact:true}).click();
  await act('助手：从空素材库选择',page.locator('[data-context-pick]'),{method:'GET',path:'/v1/assets'});
  await page.locator('#composer-context').getByText('暂无可用条目。').waitFor();
  await page.keyboard.press('Escape');
  await prompt('做方形主图').click();
  await act('助手：重新选择素材',prompt('选择主图'),{method:'GET',path:'/v1/assets'});
  const png=createCanvas(60,60).toBuffer('image/png');
  const upload=async button=>{
    const [chooser]=await Promise.all([page.waitForEvent('filechooser'),button.click()]);
    const [response]=await Promise.all([page.waitForResponse(r=>r.url().endsWith('/v1/assets') && r.request().method()==='POST'),
      chooser.setFiles({name:'合成参考.png',mimeType:'image/png',buffer:png})]);
    assert.equal(response.status(),201);
    await page.locator('.composer-references [data-remove-ref]').filter({hasText:'合成参考.png'}).waitFor();
    assert.equal(await page.locator('.agent-attach').count(),0);
  };
  await upload(page.locator('[data-upload-main]'));
  await page.locator('.composer-references [data-remove-ref]').filter({hasText:'合成参考.png'}).click();
  await page.locator('.composer-add').click();
  await page.getByRole('button',{name:'@引用文件',exact:true}).click();
  await upload(page.locator('[data-context-upload]'));
  await fresh();
  await act('助手：方形主图',prompt('做方形主图'),{method:'GET',path:'/v1/assets'});
  await prompt('第1张').click();
  await act('助手：更换主图',prompt('更换主图'),{method:'GET',path:'/v1/assets'});
  await prompt('第1张').click();
  const response=await act('助手：确认出图',prompt('开始出图'),{method:'POST',path:'/v1/media/images/batches'});
  assert.equal((await response.json()).items[0].state,'succeeded');
  await fresh();
  await prompt('新建商品草稿').click();
  await page.locator('.agent-home textarea').fill('合成工作台草稿');
  await act('助手：命名并读取草稿候选主图',page.locator('.agent-send'),{method:'GET',path:'/v1/assets'});
  await prompt('第1张').click();
  assert.equal((await read('/v1/studio/pinduoduo-drafts')).items.length,0);
  await act('助手：确认保存商品草稿',prompt('保存草稿'),{method:'PUT',path:/\/v1\/studio\/pinduoduo-drafts\/[\da-f-]+$/});
  assert.equal((await read('/v1/studio/pinduoduo-drafts')).items[0].title,'合成工作台草稿');
  const savedThread=await page.locator('.agent-history').inputValue();
  await fresh();
  await prompt('新建商品草稿').click();
  await prompt('取消').click();
  await page.locator('.agent-log').getByText('已结束当前操作。').waitFor();
  assert.equal((await read('/v1/studio/pinduoduo-drafts')).items.length,1);
  await page.locator('.agent-history').selectOption(savedThread);
  await page.locator('.agent-log').getByText('草稿已保存到当前工作区。',{exact:true}).last().waitFor();
});

test('six onboarding confirmations persist individually and reset',options,async t=>{
  const {page,open,act,read}=await createStudioFixture(t);
  await open('desk/operations',page.getByText(/上新操作清单/).first());
  for (const next of [1,2,3,4,5,6,0]) {
    const control=page.locator('[data-onboarding="'+next+'"]');
    const summary=page.locator('details').filter({has:control}).locator('summary');
    await summary.click();
    await act('上新清单步骤 '+next,control,{method:'PATCH',path:'/v1/settings'});
    assert.equal((await read('/v1/settings')).preferences.onboardingStep,next);
  }
  await open('desk/copywriting','#main .desk-extra');
  assert.equal(await page.locator('#main a[href="#create/copywriting/copywriting.generate"]').count(),1);
});
