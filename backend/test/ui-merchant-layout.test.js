import { closeSettings, menuLink, openSettings } from '../test-support/studio-menu.js';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('merchant primary actions keep their left edge across list states, themes and screen sizes', {
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout:180000,
}, async t => {
  const oldKey = process.env.FAI_MERCHANT_MODEL_KEY;
  process.env.FAI_MERCHANT_MODEL_KEY = randomBytes(32).toString('base64');
  t.after(() => {
    if (oldKey === undefined) delete process.env.FAI_MERCHANT_MODEL_KEY;
    else process.env.FAI_MERCHANT_MODEL_KEY = oldKey;
  });
  const {page, origin, api} = await createStudioFixture(t);
  page.setDefaultTimeout(30000);
  await page.goto(origin+'/merchant#models', {waitUntil:'commit'});
  const add = page.getByRole('button',{name:'添加模型',exact:true});
  const main = page.locator('#merchantContent');
  const align = async (left, right, label) => {
    const a = await left.boundingBox(), b = await right.boundingBox();
    assert.ok(a && b && Math.abs(a.x-b.x) <= 3, label + ' ' + JSON.stringify([a?.x,b?.x]));
  };
  for (const populated of [false,true]) {
    if (populated) {
      await api('POST','/v1/merchant/models',{id:'layout-model',name:'商品图',model:'upstream-photo',protocol:'openai-images',
        baseUrl:'https://example.test/v1',apiKey:'fixture-only'});
      await main.getByRole('button',{name:'重新读取'}).click();
      await main.getByRole('table').getByText('商品图',{exact:true}).waitFor();
    }
    for (const [width,material,fraction] of [[1280,'white',0.83],[390,'gray',0.5],[320,'dark',0.17]]) {
      await page.setViewportSize({width,height:800});
      await openSettings(page);
      const switcher=page.locator('.merchant-head .dm-track');
      const box=await switcher.boundingBox();
      await switcher.click({position:{x:Math.round(box.width*fraction), y:Math.round(box.height/2)}});
      await page.waitForFunction(value=>document.documentElement.dataset.material===value,material);
      await closeSettings(page);
      await add.waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
      await align(add,main.getByRole('heading',{name:'模型管理',exact:true}), '添加模型与页标题左对齐');
      await add.click();
      const dialog = page.getByRole('dialog',{name:'添加模型'});
      const save = dialog.getByRole('button',{name:'保存模型'});
      await align(save,dialog.getByLabel('模型类型'), '保存模型与表单左对齐');
      const order = await dialog.locator('footer button').allTextContents();
      assert.deepEqual(order,['保存模型','取消']);
      await save.focus();
      await page.keyboard.press('Tab');
      assert.equal(await dialog.getByRole('button',{name:'取消'}).evaluate(el=>el===document.activeElement),true);
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert.equal(await add.evaluate(el=>el===document.activeElement),true);
    }
  }
  await page.goto(origin+'/merchant#projects/'+randomUUID(),{waitUntil:'commit'});
  await main.getByRole('link',{name:'返回项目管理'}).click();
  await main.getByRole('heading',{name:'项目管理',exact:true}).waitFor();
  assert.equal(await page.locator('#merchantNav').isVisible(),true);
  for (const [route, form] of [['projects','project'],['knowledge','new-base'],['members','invite'],['shops','shop-add']]) {
    await (await menuLink(page, 'merchant', route === 'members' ? 'settings' : 'records', route)).click();
    const shortcut=main.locator('[data-focus-form="'+form+'"]');
    await shortcut.click();
    assert.equal(await page.evaluate(name=>document.activeElement?.form?.dataset.form===name,form),true);
  }
  await (await menuLink(page, 'merchant', 'records', 'projects')).click();
  await main.locator('[data-focus-form=project]').click();
  const project=main.locator('[data-form=project]');
  const name='布局回归项目';
  await project.getByLabel('项目名称').fill(name);
  await page.route('**/v1/projects', route => route.fulfill({
    status:503, json:{error:{code:'TEMPORARY_READONLY',message:'稍后再试'}},
  }),{times:1});
  await project.getByRole('button',{name:'创建项目'}).click();
  await project.getByRole('alert').filter({hasText:'稍后再试'}).waitFor();
  assert.equal(await project.getByLabel('项目名称').inputValue(),name);
  await project.getByRole('button',{name:'创建项目'}).click();
  await main.getByRole('heading',{name,exact:true}).waitFor();
});
