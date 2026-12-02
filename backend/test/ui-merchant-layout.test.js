import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { navigationControlContrast, renderedContrast, settleAppearance } from '../test-support/studio-contrast.js';
import { openSettings } from '../test-support/studio-menu.js';
import { merchantRoutes } from '../test-support/studio-routes.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const browserTest = {skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 180000};

test('seven keyboard-operable domains, mobile selection and search reach the registered merchant pages', browserTest, async t => {
  const {page, origin, open, api} = await createStudioFixture(t, {requestRateLimitMax:4000});
  await api('PUT','/v1/copywriting/rules/pinduoduo',{revision:0,titleLimit:30,sellingPointLimit:20,forbiddenPhrases:[]});
  await open('/merchant', page.getByRole('heading',{name:'工作台',exact:true}));
  const nav = page.locator('#merchantNav'), select = page.locator('#merchantPage'), directory = page.locator('#merchantDirectoryLink');
  const domain = nav.locator('details[open] > summary');
  assert.deepEqual(await nav.locator('summary').allTextContents(), ['总览','执行与用量','店铺经营','AI 能力','知识与内容','企业管理','服务接入']);
  assert.deepEqual(await domain.allTextContents(), ['总览']);
  assert.deepEqual((await select.locator('option').evaluateAll(nodes => nodes.map(n=>n.value))).sort(), [...merchantRoutes].sort());
  const hardware = nav.locator('summary').filter({hasText:'服务接入'});
  await hardware.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await domain.allTextContents(), ['服务接入']);
  await page.keyboard.press('Tab');
  assert.equal(await nav.locator('a[href="#connections"]').evaluate(n=>n===document.activeElement && n.matches(':focus-visible')),true);
  await page.keyboard.press('Enter');
  await page.getByRole('heading',{name:'服务接入',exact:true}).waitFor();
  assert.equal(await nav.locator('[aria-current]').getAttribute('href'),'#connections');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog',{name:'查找功能'});
  await search.getByRole('searchbox').fill('前台功能查找');
  await search.getByRole('link',{name:'前台功能查找',exact:true}).waitFor();
  await page.keyboard.press('Enter');
  await directory.locator('xpath=self::*[@aria-current="page"]').waitFor();
  assert.equal(await domain.count(),0);

  await page.setViewportSize({width:390,height:844});
  assert.equal(await nav.isVisible(), false);
  for (const route of merchantRoutes) {
    await select.selectOption(route);
    await page.waitForFunction(id => {
      const content = document.querySelector('#merchantContent');
      return location.hash === '#' + id && document.querySelector('#merchantPage').value === id &&
        (document.querySelector('#merchantNav [aria-current="page"]')?.hash === '#' + id ||
          (id === 'workbench' && document.querySelector('#merchantDirectoryLink').ariaCurrent === 'page')) &&
        !content.hasAttribute('aria-busy') && content.innerText.trim();
    },route);
    const main = page.locator('#merchantContent');
    assert.doesNotMatch(await main.innerText(), /后台读取失败|记录不可用|未找到后台页面|没有管理权限/, route);
    assert.equal(await main.locator('[data-retry]:visible').count(), 0, route);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),route);
  }
  for (const [fragment, selector, expected] of [
    ['copy-review/taobao','[aria-label="校验平台"] [aria-current]','淘宝'],
    ['feedback/pending','select[name=feedbackState]','pending'],
    ['schedules/failed','[data-form=schedules-filter] select[name=state]','failed'],
  ]) {
    await open('/merchant#'+fragment,selector);
    const control=page.locator(selector);
    assert.equal(await control.evaluate(n=>n.value ?? n.textContent),expected);
  }
  await page.goto(origin+'/merchant#missing-page');
  await page.getByRole('heading',{name:'未找到后台页面'}).waitFor();
  assert.equal(await select.inputValue(),'');
  await page.getByRole('link',{name:'返回总览'}).click();
  await page.getByRole('heading',{name:'工作台',exact:true}).waitFor();
});

test('merchant navigation, headings and table labels remain readable across six appearances and four viewports',
  {...browserTest,timeout:240000}, async t => {
  const {page, open} = await createStudioFixture(t);
  const output = process.env.FAI_MERCHANT_AUDIT_DIR;
  if (output) await mkdir(output,{recursive:true});
  const sizes = [[1366,768],[1536,864],[1920,1080],[390,844]];
  const metrics = [], failures = [];
  await open('/merchant#members','[data-form=filters]');
  const saved = () => page.waitForResponse(response => response.request().method()==='PATCH' &&
    new URL(response.url()).pathname==='/v1/settings' && response.status()===200);
  for (const style of ['glass','pro']) for (const [material,fraction] of [
    ['white',0.83],['gray',0.5],['dark',0.17],
  ]) {
    if (await page.locator('html').getAttribute('data-style')!==style) {
      const drawer=await openSettings(page);
      await drawer.locator('[data-theme-open]').click();
      await Promise.all([saved(), page.locator('#themeDialog [data-studio-style="'+style+'"]').click()]);
      await page.keyboard.press('Escape');
    }
    if (await page.locator('html').getAttribute('data-material')!==material) {
      const switcher=page.locator('.merchant-head .dm-track');
      const box=await switcher.boundingBox();
      await Promise.all([saved(),switcher.click({position:{x:Math.round(box.width*fraction),y:Math.round(box.height/2)}})]);
    }
    await page.waitForFunction(([style, material]) => document.documentElement.dataset.style === style &&
      document.documentElement.dataset.material === material, [style,material]);
    for (const [width,height] of sizes) {
      await page.setViewportSize({width,height});
      await settleAppearance(page);
      const key = [style,material,width].join('-');
      const box = await page.locator('#merchantContent h1').boundingBox();
      assert.ok(box && box.x>=0 && box.x+box.width<=width+1,key);
      const region=page.getByRole('region',{name:'企业成员',exact:true});
      assert.equal(await region.evaluate(n=>n.tabIndex),0,key);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),key);
      assert.equal(await page.locator('#merchantPage').isVisible(),width===390,key);
      assert.equal(await page.locator('#merchantNav').isVisible(),width!==390,key);
      const samples=await renderedContrast(page, '#merchantRole, #merchantScopeLabel, #merchantContextLine, #merchantNav summary, #merchantNav a[aria-current], #merchantContent h1, #merchantContent .live-muted, #merchantContent th, #merchantContent td strong');
      assert.ok(samples.length>=3,key);
      const lowest = samples.reduce((a,b)=>a.ratio<b.ratio?a:b);
      metrics.push({key, count:samples.length, minimum:lowest.ratio, lowest:lowest.text});
      for(const sample of samples) if(sample.ratio<4.5) failures.push({key,...sample});
      if (output) await page.screenshot({path:join(output,key+'.png'),animations:'disabled'});
      if (width===1366) {
        const summary=page.locator('.merchant-domain[open] summary');
        await page.keyboard.press('Tab');
        await summary.focus();
        const control=await navigationControlContrast(page,summary,page.locator('#merchantFind svg'));
        assert.ok(control.ring>=3 && control.ringWidth>=2 && control.icon>=3,key+' '+JSON.stringify(control));
        metrics.at(-1).controls=control;
        await summary.evaluate(el=>el.blur());
      }
    }
  }
  t.diagnostic(JSON.stringify(metrics));
  if (output) await writeFile(join(output,'rendered-contrast.json'),JSON.stringify({metrics,failures},null,2));
  assert.deepEqual(failures,[]);
});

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
      const switcher=page.locator('.merchant-head .dm-track');
      const box=await switcher.boundingBox();
      await switcher.click({position:{x:Math.round(box.width*fraction), y:Math.round(box.height/2)}});
      await page.waitForFunction(value=>document.documentElement.dataset.material===value,material);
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
  const pageSelect = page.locator('#merchantPage');
  assert.equal(await pageSelect.isVisible(),true);
  for (const [route, form] of [['projects','project'],['knowledge','new-base'],['members','invite'],['shops','shop-add']]) {
    await pageSelect.selectOption(route);
    const shortcut=main.locator('[data-focus-form="'+form+'"]');
    await shortcut.click();
    assert.equal(await page.evaluate(name=>document.activeElement?.form?.dataset.form===name,form),true);
  }
  await pageSelect.selectOption('projects');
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

test('merchant detail pages, directory and recovery controls remain usable with reduced transparency and forced colors',
  browserTest,async t => {
  const {page,open}=await createStudioFixture(t);
  await page.setViewportSize({width:1366,height:768});
  const output=process.env.FAI_MERCHANT_AUDIT_DIR;
  if(output) await mkdir(output,{recursive:true});
  async function capture(name) {
    if(!output) return;
    await settleAppearance(page);
    await page.screenshot({path:join(output,name+'.png'),animations:'disabled'});
  }
  await open('/merchant',page.locator('#merchantContent .adm-kpi-val').first());
  await capture('01-overview');
  await page.locator('#merchantDirectoryLink').click();
  await page.locator('[data-surface-search]').fill('个人记忆');
  await page.locator('.governance-feature').first().waitFor();
  assert.match(await page.locator('[data-feature-results]').innerText(),/成员私有/);
  await capture('02-directory');
  await open('/merchant#features',page.locator('.merchant-feature-row').first());
  await page.locator('.merchant-feature-row summary').first().click();
  await capture('03-features');
  await open('/merchant#connections', page.getByRole('heading',{name:'服务接入',exact:true}));
  await capture('04-connections');
  await open('/merchant#unknown',page.getByRole('heading',{name:'未找到后台页面'}));
  await capture('05-unknown');
  await open('/merchant#members','[data-form=filters]');
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia',{features:[
    {name:'prefers-reduced-transparency',value:'reduce'},{name:'prefers-reduced-motion',value:'reduce'},
  ]});
  assert.equal(await page.evaluate(()=>matchMedia('(prefers-reduced-transparency: reduce)').matches),true);
  const surface=page.locator('#merchantContent .live-panel').first();
  assert.equal(await surface.evaluate(el=>getComputedStyle(el).backdropFilter),'none');
  await capture('06-reduced-transparency');
  await page.emulateMedia({forcedColors:'active',reducedMotion:'reduce'});
  const summary=page.locator('#merchantNav summary').filter({hasText:'AI 能力'});
  await page.keyboard.press('Tab');
  await summary.focus();
  assert.equal(await summary.evaluate(el=>el.matches(':focus-visible') && getComputedStyle(el).outlineStyle!=='none'),true);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert.equal(await page.locator('#merchantNav [href="#features"]').evaluate(el=>el===document.activeElement),true);
  await capture('07-forced-colors-keyboard');
});
