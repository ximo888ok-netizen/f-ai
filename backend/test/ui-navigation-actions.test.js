import { openSettings } from '../test-support/studio-menu.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { studioRoutes, merchantRoutes, categories } from '../test-support/studio-routes.js';

const enabled = Boolean(process.env.FAI_TEST_PLAYWRIGHT_PATH);

function ready() {
  const main = document.querySelector(location.pathname === '/merchant' ? '#merchantContent' : '#main');
  return (document.querySelector('#commerce-directory')?.getBoundingClientRect().height > 0 ||
    (main?.firstElementChild && main.getBoundingClientRect().height > 0 && main.innerText.trim() &&
      !/正在读取(工作区|工作台|后台数据)…/.test(main.innerText)));
}

test('follow every distinct local navigation destination and switch each scene tab in the served directory', {
  skip: !enabled, timeout: 900000,
}, async t => {
  const { page, origin, api } = await createStudioFixture(t, { requestRateLimitMax: 6000 });
  for (const platform of ['taobao','pinduoduo','douyin']) {
    await api('PUT','/v1/copywriting/rules/'+platform,{revision:0,titleLimit:30,sellingPointLimit:50,forbiddenPhrases:[]});
  }
  const views = new Set([...studioRoutes,...categories].map(v => '/#'+v).concat(merchantRoutes.map(v=>'/merchant#'+v)));
  const checked = new Set(), tabsChecked = new Set();
  async function mount(route, tab) {
    await page.goto(origin+route);
    await page.waitForFunction(ready);
    if (tab) {
      const control = page.locator('[role=tab][aria-controls="'+tab+'"]');
      await control.click();
      assert.equal(await control.getAttribute('aria-selected'),'true');
      await page.locator('[id="'+tab+'"]').waitFor();
    }
  }
  for (const view of views) {
    await mount(view);
    const area = page.locator('#main:visible, #commerce-directory:visible, #merchantContent:visible').last();
    const tabs = await area.locator('[role=tab][aria-controls]:visible').evaluateAll(els=>els.map(e=>e.getAttribute('aria-controls')));
    for (const tab of tabs.length ? tabs : [null]) {
      if (tab) { await mount(view,tab); tabsChecked.add(view+' '+tab); }
      const links = await area.locator('a[href]').evaluateAll(els => [...new Set(els.filter(e => {
        if (e.getClientRects().length) return true;
        // Closed details are rendered by the browser. Hidden tabs and feature
        // panels have a separate entry path in this traversal.
        if (!e.closest('details:not([open])') || e.closest('[hidden]')) return false;
        for (let node = e; node; node = node.parentElement) {
          if (getComputedStyle(node).display === 'none') return false;
        }
        return true;
      }).map(e=>e.getAttribute('href')))]);
      for (const href of links) {
        if (!href || !/^(?:#|\/(?:merchant)?(?:#|$))/.test(href) || /^#(?:main|merchantContent)$/.test(href)) continue;
        const dest = new URL(href, origin+view);
        const key = dest.pathname + dest.hash;
        if (checked.has(key)) continue;
        await mount(view, tab);
        const candidates = area.locator('a[href="'+href+'"]');
        if (!await area.locator('a[href="'+href+'"]:visible').count()) {
          for(const candidate of await candidates.all()){
            if(await candidate.evaluate(el=>Boolean(el.closest('[hidden]')))) continue;
            for(const fold of await candidate.locator('xpath=ancestor::details').all()){
              const summary=fold.locator(':scope > summary');
              if(!await fold.evaluate(n=>n.open) && await summary.isVisible()) await summary.click();
            }
            if(await candidate.isVisible()) break;
          }
        }
        const anchor = area.locator('a[href="'+href+'"]:visible').first();
        await Promise.all([
          page.waitForURL(dest.href, { waitUntil: 'domcontentloaded' }),
          anchor.click(),
        ]);
        await page.waitForFunction(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
        await page.waitForFunction(ready);
        assert.equal(new URL(page.url()).origin,origin);
        const problems = await page.locator('.live-error:visible,[data-retry]:visible,[data-form=auth]:visible').allTextContents();
        assert.deepEqual(problems, [], 'Broken link '+view+' → '+key);
        checked.add(key);
        const url = new URL(page.url());
        views.add(url.pathname+url.hash);
        assert.ok(views.size <= 600, 'Unbounded navigation from '+view);
      }
    }
  }
  assert.ok(checked.size >= studioRoutes.length, 'Only '+checked.size+' local entry destinations exercised');
  assert.ok(tabsChecked.size >= 6, 'Missing scene tabs');
  t.diagnostic('Navigation clicks verified: '+checked.size+' destinations, '+tabsChecked.size+' scene tabs');
});

test('knowledge opens directly and workspace materials are accessible from AI assets and old bookmarks', {
  skip: !enabled, timeout: 120000,
}, async t => {
  const {page,open,act,read}=await createStudioFixture(t);
  const nav=page.locator('#nav');
  await open('home',nav);
  const knowledge=nav.getByRole('link',{name:'知识库',exact:true});
  assert.equal(await knowledge.getAttribute('href'),'#resources');
  await knowledge.click();
  await page.locator('.kb-center').getByRole('heading',{name:'知识库中心'}).waitFor();
  assert.equal(await page.locator('#main').getByText('工作区素材',{exact:true}).count(),0);
  for(const bookmark of ['data','data/knowledge']){
    await open(bookmark,'.kb-center');
    assert.equal(new URL(page.url()).hash,'#resources');
  }
  await nav.getByRole('link',{name:'AI资产',exact:true}).click();
  await page.getByRole('link',{name:'工作区素材',exact:true}).click();
  const upload=page.locator('[data-form="upload"]');
  await upload.waitFor();
  assert.equal(await nav.getByRole('link',{name:'AI资产',exact:true}).getAttribute('aria-current'),'page');
  await upload.locator('[name=file]').setInputFiles({name:'参考商品.png',mimeType:'image/png',buffer:createCanvas(48,48).toBuffer('image/png')});
  await upload.locator('[name=source]').fill('商品实拍');
  await upload.locator('[name=purpose]').fill('首帧参考');
  const file=await (await act('上传工作区素材',upload.getByRole('button',{name:'上传至工作区'}),{method:'POST',path:'/v1/assets',status:201})).json();
  await page.locator('a[href="#assets/'+file.id+'"]').click();
  await page.getByRole('link',{name:'作为首帧制作视频'}).click();
  await page.locator('[data-video-quick-cover="'+file.id+'"][aria-pressed=true]').waitFor();
  await open('data/files',upload);
  assert.equal(new URL(page.url()).hash,'#assets');
  await page.getByRole('link',{name:'返回AI资产'}).click();
  await page.getByRole('heading',{name:'AI资产',exact:true}).waitFor();
  assert.equal((await read('/v1/assets/generated')).items.length,0);
});

test('sidebar opens capabilities and knowledge through the API and both skip links focus the current content', {
  skip: !enabled, timeout: 90000,
}, async t => {
  const {page, open, act} = await createStudioFixture(t);
  await open('home', page.locator('[data-switch-scene]').first());
  for (const [route, path, title] of [
    ['capabilities', '/v1/library', '能力中心'],
    ['resources', '/v1/knowledge/bases', '知识库中心'],
  ]) {
    await act('侧栏打开' + title, page.locator('#sidebarMainMode > nav a[href="#' + route + '"]'), {method: 'GET', path});
    await page.locator('#main').getByRole('heading', {name: title, exact: true, level: 1}).waitFor();
  }
  for (const [id, heading] of [['main', '知识库中心'], ['merchantContent', '管理操作记录']]) {
    if (id === 'merchantContent') await open('/merchant#audit', '#merchantContent h1');
    const link = page.locator('a.skip[href="#' + id + '"]');
    await link.focus();
    await link.press('Enter');
    await page.waitForFunction(target => document.activeElement?.id === target, id);
    await page.locator('#' + id).getByRole('heading', {name: heading, exact: true, level: 1}).waitFor();
  }
});

test('directory feature switches, cancellation, shell search, theme, motion, about and mobile navigation', {
  skip: !enabled, timeout: 150000,
}, async t => {
  const {page,open,read,act} = await createStudioFixture(t);
  const first = page.locator('[data-switch-scene]').first();
  await open('home',first);
  const plugins = await page.locator('[data-switch-scene]').evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length).map(n=>n.dataset.switchScene));
  assert.equal(plugins.length,5);
  for (const id of plugins) {
    const toggle = page.locator('[data-switch-scene="'+id+'"]:visible');
    const dialog = page.locator('dialog[open]');
    await toggle.click();
    await dialog.locator('button[value=cancel]').last().click();
    assert.equal(await toggle.getAttribute('aria-checked'),'true');
    const path = '/v1/merchant/features/'+id;
    await toggle.click();
    await act('确认停用首页插件 '+id,dialog.locator('button[value=confirm]'),{method:'PUT',path});
    await page.locator('[data-switch-scene="'+id+'"][aria-checked=false]:visible').waitFor();
    assert.equal((await read('/v1/merchant/features')).items.find(f=>f.id===id).enabled,false);
    await act('重新启用首页插件 '+id,toggle,{method:'PUT',path});
    await page.locator('[data-switch-scene="'+id+'"][aria-checked=true]:visible').waitFor();
    assert.equal((await read('/v1/merchant/features')).items.find(f=>f.id===id).enabled,true);
  }
  await page.locator('#workbenchSearch:visible').fill('zz-fixture-no-plugin');
  await page.getByText('没有匹配的插件或能力。').waitFor();
  await page.locator('#workbenchSearch:visible').fill('');
  await (await openSettings(page)).locator('[data-about]').click();
  await page.locator('#studio-about[open] button').click();
  assert.equal(await page.locator('#studio-about').isVisible(),false);
  await page.locator('[data-find-navigation]:visible').first().click();
  const finder = page.locator('#navigationSearch[open]');
  await finder.locator('input').fill('素材库');
  await act('搜索并进入素材库',finder.locator('a[href="#assets"]'),{method:'GET',path:'/v1/assets'});
  await page.locator('[data-form=upload]').waitFor();
  assert.equal(await page.locator('.material-trigger,#material-overlay,[data-account-appearance]').count(),0);
  const track=page.locator('.head-themes .dm-track');
  const rect=await track.boundingBox();
  for(const [fraction,material] of [[0.17,'dark'],[0.5,'gray'],[0.83,'white']]){
    const [saved]=await Promise.all([page.waitForResponse(r=>r.request().method()==='PATCH' && r.url().endsWith('/v1/settings')),
      track.click({position:{x:Math.round(rect.width*fraction),y:Math.round(rect.height/2)}})]);
    assert.equal(saved.status(),200);
    assert.equal(await page.locator('html').getAttribute('data-material'),material);
  }
  await page.setViewportSize({width:390,height:844});
  await page.locator('#studioMenu').click();
  await page.locator('#appSidebar.mobile-open').waitFor();
  await page.locator('#sidebarBackdrop').click({position:{x:375,y:300}});
  assert.equal(await page.locator('#studioMenu').getAttribute('aria-expanded'),'false');
});
