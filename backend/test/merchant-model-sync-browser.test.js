import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('a foreground workbench discovers additions made outside its browser without losing a prepared image prompt', {
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout:120000,
}, async t => {
  const previous = process.env.FAI_MERCHANT_MODEL_KEY;
  process.env.FAI_MERCHANT_MODEL_KEY = randomBytes(32).toString('base64');
  t.after(() => { if (previous === undefined) delete process.env.FAI_MERCHANT_MODEL_KEY; else process.env.FAI_MERCHANT_MODEL_KEY=previous; });
  const {page, origin, api} = await createStudioFixture(t);
  page.setDefaultTimeout(30000);
  await page.goto(origin+'/#desk/image/advanced', {waitUntil:'domcontentloaded'});
  const form=page.locator('[data-image-mode=advanced]');
  const select=form.getByRole('combobox',{name:'生图模型',exact:true});
  await select.waitFor();
  assert.equal(await select.isDisabled(),true);
  const draft='保留刚编辑的商品画面要求';
  await form.locator('[name=prompt]').fill(draft);
  const add = id => api('POST','/v1/merchant/models',{
    id, protocol:'openai-images', name:'企业生图'+id, model:'upstream-'+id,
    baseUrl:'https://fixture.example.test/v1', apiKey:'local-test-key',
  });
  await add('photo-a');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const notice=page.getByRole('button',{name:'模型目录有更新 · 重新读取'});
  await notice.waitFor();
  assert.equal(await select.isDisabled(),true);
  await notice.click();
  await form.locator('[name=modelId] option[value=photo-a]').waitFor({state:'attached'});
  assert.equal(await select.isEnabled(),true);
  assert.equal(await select.inputValue(),'photo-a');
  await add('photo-b');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await notice.click();
  await form.locator('[name=modelId] option[value=photo-b]').waitFor({state:'attached'});
  assert.equal(await select.inputValue(),'photo-a');
  assert.equal(await form.locator('[name=prompt]').inputValue(),draft);
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  let entered;
  const requested=new Promise(resolve=>{entered=resolve;});
  await page.route('**/v1/plugins',async route=>{entered();await held;await route.continue();},{times:1});
  await add('photo-c');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await requested;await form.locator('[name=prompt]').fill('读取期间新编辑的内容');release();
  await notice.waitFor();
  assert.equal(await form.locator('[name=modelId] option[value=photo-c]').count(),0);
  assert.equal(await form.locator('[name=prompt]').inputValue(),'读取期间新编辑的内容');
});

test('a change between the original model list and the initial refresh is applied, not just fingerprinted',{
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:120000
},async t=>{
  const previous=process.env.FAI_MERCHANT_MODEL_KEY;
  process.env.FAI_MERCHANT_MODEL_KEY=randomBytes(32).toString('base64');
  t.after(()=>{if(previous===undefined)delete process.env.FAI_MERCHANT_MODEL_KEY;else process.env.FAI_MERCHANT_MODEL_KEY=previous;});
  const {page,open,api}=await createStudioFixture(t);
  const entered=Promise.withResolvers(), release=Promise.withResolvers();
  await page.route('**/v1/models',async route=>{entered.resolve();await release.promise;await route.continue();},{times:1});
  await open('desk/image/advanced','[data-image-mode=advanced]');
  await entered.promise;
  const select=page.locator('[data-image-mode=advanced] [name=modelId]');
  assert.equal(await select.isDisabled(),true);
  await api('POST','/v1/merchant/models',{id:'new-first-read',name:'初始化期间启用',model:'upstream-first',
    protocol:'openai-images',baseUrl:'https://fixture.example.test/v1',apiKey:'local-test-key'});
  release.resolve();
  await select.locator('option[value=new-first-read]').waitFor({state:'attached'});
  assert.equal(await select.isEnabled(),true);
});
