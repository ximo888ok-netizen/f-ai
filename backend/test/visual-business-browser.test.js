import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

const snapshots = process.env.FAI_BUSINESS_SCREENSHOTS;
const materials = [['white', 'glass', 'light'], ['gray', 'noir', 'dark'], ['dark', 'glass', 'dark']];

// Check the winning declarations on rendered elements, including any late-loaded route CSS.
async function inspect(page, checks) {
  return page.evaluate(checks => {
    const errors = [];
    const sample = document.createElement('span');
    sample.hidden = true;
    document.body.append(sample);
    for (const [selector, property, target] of checks) {
      const el = document.querySelector(selector);
      if (!el) {
        errors.push(selector + ' missing');
        continue;
      }
      let expected = target;
      if (target.startsWith('--')) {
        const value = getComputedStyle(document.documentElement).getPropertyValue(target).trim();
        if (!value) {
          errors.push(target + ' missing');
          continue;
        }
        sample.style.color = value;
        expected = getComputedStyle(sample).color;
      }
      const actual = getComputedStyle(el).getPropertyValue(property);
      if (actual !== expected) errors.push(selector + ' ' + property + ': ' + actual + ' (expected ' + expected + ')');
    }
    sample.remove();
    return errors;
  }, checks);
}

const card = selector => [[selector, 'background-color', '--surface-card'], [selector, 'background-image', 'none'],
  [selector, 'backdrop-filter', 'none']];
const preview = selector => [[selector, 'background-color', '--surface-preview'], [selector, 'background-image', 'none']];
const cost = selector => [selector, 'color', '--warm-ink'];

function appearance(page, style, theme = 'glass', scheme = 'light') {
  return page.evaluate(async ([style, theme, scheme]) => {
    window.applyStudioStyle(style);
    window.applyStudioTheme(theme, scheme);
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(document.getAnimations().filter(animation => animation instanceof CSSTransition &&
      animation.effect?.getComputedTiming().endTime <= 1000).map(animation => animation.finished));
  }, [style, theme, scheme]);
}

test('business components use the shared preview, category and task status roles', async () => {
  const css = name => readFile(new URL('../../前端设计审查/' + name, import.meta.url), 'utf8');
  const [image, video, knowledge, directory, tasks] = await Promise.all([
    css('image-generation/style.css'), css('live-video-quick.css'), css('knowledge-center.css'),
    css('library-directory.css'), css('live.css'),
  ]);
  assert.match(image, /\.quick-image-stage\.card\s*\{[^}]*var\(--surface-preview\)/);
  assert.match(image, /\[data-quick-cost\]\)[^{]*\{[^}]*var\(--warm-ink\)/);
  assert.match(video, /\.video-quick-preview\s*\{[^}]*var\(--surface-preview\)/);
  assert.match(knowledge, /\.kb-mark\s*\{[^}]*var\(--cat-knowledge\)/);
  assert.match(directory, /\.lib-tabs \.studio-icon,[^{]*\{[^}]*var\(--cat-data\)/);
  for (const [state, role] of Object.entries({succeeded:'ok', running:'info', failed:'danger', pending:'warn'})) {
    const selector = '.task-state-dot[^{}]*\\[data-state="' + state + '"\\][^{}]*';
    assert.match(tasks, new RegExp(selector + '\\{[^}]*var\\(--' + role + '\\)'));
  }
});

test('a completed brief makes the image or video submit button the primary action', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 150000,
}, async t => {
  const { page, open } = await createStudioFixture(t, { configureProviders(providers) {
    providers.set('gateway', { supports: capability => ['image.main-image', 'video.compose'].includes(capability.id) });
  } });
  await page.setViewportSize({ width: 1366, height: 768 });
  if (snapshots) await mkdir(snapshots, { recursive: true });
  for (const [kind, route, field, submit] of [
    ['image', 'desk/image', '.quick-image-form textarea[name="notes"]', '.quick-image-footer button[type=submit]'],
    ['video', 'desk/video/prompt', '.video-composer textarea[name="prompt"]', '.video-prompt-footer button[type=submit]'],
  ]) {
    await open(route, field);
    assert.ok(await page.locator(submit).isDisabled());
    await page.locator(field).fill('展示杯身的白色釉面与手柄的轮廓。');
    assert.ok(await page.locator(submit).isEnabled());
    for (const style of ['glass', 'pro']) {
      await appearance(page, style);
      assert.deepEqual(await inspect(page, [[submit, 'background-color', '--action-strong'],
        [submit, 'color', '--on-action-strong']]), []);
      assert.equal(await page.locator('[data-dual-next]').count(),0);
      if (snapshots) await page.screenshot({ path: join(snapshots, [kind, style, 'ready.png'].join('-')) });
    }
  }
});

test('workspace glass follows the current page and preserves the workbench material on return', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 120000,
}, async t => {
  const { page, open } = await createStudioFixture(t);
  const material = () => page.locator('.titlebar').evaluate(el => {
    const css = getComputedStyle(el);
    return [css.backgroundColor, css.borderRadius, css.boxShadow];
  });
  await open('home', '#commerce-directory');
  const original = await material();
  await open('settings/general', '.settings-shell');
  assert.notDeepEqual(await material(), original);
  await appearance(page, 'pro');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--mist-rim')), '');
  await appearance(page, 'glass');
  await open('desk/image', '.quick-image-form');
  assert.deepEqual(await material(), original);
  await open('capabilities', page.locator('.lib-record').first());
  assert.notDeepEqual(await material(), original);
  await open('home', '#commerce-directory');
  assert.deepEqual(await material(), original);
});

test('authenticated production, workbench and management surfaces follow the active material', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: snapshots ? 900000 : 300000,
}, async t => {
  const platformOperatorIds = new Set();
  const { page, db, origin, workspace, session } = await createStudioFixture(t, { platformOperatorIds });
  platformOperatorIds.add(session.account.id);
  await db.query(`INSERT INTO tasks(id,workspace_id,account_id,capability_id,provider_id,plugin_id,input,
    request_hash,idempotency_key,state,cost,result) VALUES($1,$2,$3,'image.main-image','model:fixture','image',
    '{}','visual',$4,'succeeded',1,$5)`, [randomUUID(), workspace, session.account.id, randomUUID(),
    JSON.stringify({ type:'image', url:'https://example.test/result.png' })]);
  await page.setViewportSize({ width: 1536, height: 864 });
  if (snapshots) await mkdir(snapshots, { recursive: true });
  const routes = [
    ['products', '/#products', '[data-form="new-product"]', [
      ...card('#main .live-panel'), ['[data-form="new-product"] input', 'background-color', '--surface-sunken'],
    ]],
    ['image', '/#desk/image', '.quick-image-form', [
      ...card('.quick-image-form'), ...preview('.quick-image-stage'), cost('[data-quick-cost]'),
      cost('[data-quick-wallet]'), ['.quick-image-config textarea', 'background-color', '--surface-sunken'],
    ]],
    ['video', '/#desk/video/prompt', '.video-composer', [...card('.video-composer'), cost('[data-video-cost]')]],
    ...['quick', 'director'].map(mode => ['video-' + mode, '/#desk/video/' + mode, '.video-quick-stage', [
      ...card('.video-quick-stage'), ...preview('.video-quick-preview'), cost('[data-video-quick-cost]'),
    ]]),
    ['tasks', '/#tasks', '.live-item', [...card('#main .live-panel'),
      ['.task-state-dot[data-state="succeeded"]', 'color', '--ok']]],
    ['knowledge', '/#resources', '.kb-center', [...card('.kb-center'), ['.kb-mark', 'color', '--cat-knowledge']]],
    ['directory', '/#capabilities', '.lib-record', [...card('.lib-record'), ['.lib-tabs .studio-icon', 'color', '--cat-data']]],
    ['assets', '/#library', '.ai-work', [...card('.ai-work'), ...preview('.ai-work-preview')]],
    ['merchant', '/merchant#members', '.merchant-table th', [...card('#merchantContent .live-panel'),
      ['.merchant-table th', 'background-color', '--surface-sunken'], ['.tag[data-tone="success"]', 'color', '--ok'],
      ['[data-form="invite"] button.primary', 'background-color', '--action-strong']]],
    ['merchant-models', '/merchant#models', '.adm-panel', [...card('.adm-panel'),
      ['[data-filter="kind"]', 'background-color', '--surface-sunken']]],
    ['merchant-metrics', '/merchant#overview', '.adm-kpi-val', [...card('.adm-kpi-card'),
      ['.adm-kpi-val', 'color', '--ink-1']]],
    ...['/platform#overview', '/merchant#platform/overview'].map((route, index) => [
      index ? 'merchant-platform' : 'platform', route, '.platform-metrics .card', [...card('.platform-metrics .card'),
        ['.platform-metrics dd', 'color', '--ink-1'], ['main a.primary', 'background-color', '--action-strong']],
    ]),
  ];
  for (const [name, path, ready, checks] of routes) await t.test(name, async () => {
    await page.goto(origin + path, { waitUntil: 'domcontentloaded' });
    try { await page.locator(ready).first().waitFor(); }
    catch (error) {
      const content = await page.locator('#main, #merchantContent, #platformContent').first().innerText();
      throw new Error(path + ' could not display ' + ready + ': ' + content.slice(0, 500), { cause: error });
    }
    for (const style of ['glass', 'pro']) for (const [material, theme, scheme] of materials) {
      await appearance(page, style, theme, scheme);
      const key = [name, style, material].join('-');
      assert.deepEqual(await inspect(page, checks), [], key);
      if (name === 'merchant') assert.equal(await page.locator('[data-focus-form]').evaluate(el =>
        getComputedStyle(el).backgroundColor === getComputedStyle(document.querySelector('[data-form="invite"] .primary')).backgroundColor), false, 'form navigation has secondary emphasis');
      if (snapshots) await page.screenshot({ path: join(snapshots, key + '.png') });
    }
  });
  await t.test('image and video generation actions fit the three desktop sizes', async () => {
    const overflows = [];
    for (const route of ['desk/image', 'desk/video/prompt', 'desk/video/quick', 'desk/video/director']) {
      await page.goto(origin + '/#' + route, { waitUntil: 'domcontentloaded' });
      const submit = page.locator('.quick-image-footer button[type=submit], .video-prompt-footer button[type=submit]');
      await submit.waitFor();
      for (const [width, height] of [[1366, 768], [1536, 864], [1920, 1080]]) {
        await page.setViewportSize({ width, height });
        const visible = await submit.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
        });
        if (!visible) overflows.push(route + ' ' + width + '×' + height);
        const wasted = await submit.evaluate(el=>{
          const pane=el.form.querySelector('.quick-image-config');
          return pane && pane.scrollHeight > pane.clientHeight+1 ? innerHeight-el.form.getBoundingClientRect().bottom : 0;
        });
        if(wasted>125)overflows.push(route+' unused editing space '+Math.round(wasted)+'px');
      }
    }
    assert.deepEqual(overflows, []);
  });
  await t.test('knowledge creation dialog shows a keyboard focus ring and restores focus on Escape', async () => {
    await page.goto(origin + '/#resources', { waitUntil: 'domcontentloaded' });
    const trigger = page.getByRole('button', { name: '新建知识库', exact: true });
    await trigger.focus();
    await trigger.press('Enter');
    const dialog = page.getByRole('dialog', { name: '新建知识库' });
    await dialog.waitFor();
    const input = dialog.getByRole('textbox', { name: '知识库名称' });
    assert.ok(await input.evaluate(el => el === document.activeElement && el.matches(':focus-visible')));
    assert.deepEqual(await inspect(page, [['.kb-dialog[open]', 'background-color', '--surface-float'],
      ['.kb-dialog input', 'outline-color', '--brand'], ['.kb-dialog input', 'outline-style', 'solid']]), []);
    await page.keyboard.press('Escape');
    assert.ok(await trigger.evaluate(el => el === document.activeElement));
  });
});
