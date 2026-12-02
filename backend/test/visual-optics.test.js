import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

const assets = new URL('../../前端设计审查/', import.meta.url);
const read = name => readFile(new URL(name, assets), 'utf8');

test('the appearance chooser defines only its two supported swatches', async () => {
  const css = await read('theme-palettes.css');
  const swatches = [...css.matchAll(/\[data-chip="([^"]+)"\]/g)].map(match => match[1]);
  assert.deepEqual([...new Set(swatches)].sort(), ['glass', 'noir']);
});

test('old URL, storage and application palette values resolve to glass before first paint', async () => {
  const source = await read('themes.js');
  for (const legacy of ['paper', 'jade', 'tide', 'rose', 'amber']) {
    for (const fromUrl of [true, false]) {
      const root = {dataset:{}};
      const window = {};
      runInNewContext(source, {
        URLSearchParams, window,
        location: {search: fromUrl ? '?theme=' + legacy : ''},
        localStorage: {getItem: () => JSON.stringify({studioTheme:legacy})},
        document: {documentElement:root, querySelector:() => null, querySelectorAll:() => [],
          getElementById:() => null, addEventListener() {}},
        matchMedia: () => ({matches:false, addEventListener() {}}),
      });
      assert.equal(root.dataset.theme, 'glass');
      assert.equal(root.dataset.material, 'white');
      window.applyStudioTheme(legacy);
      assert.equal(root.dataset.material, 'white', 'default display for ' + legacy);
    }
  }
});

test('the pro palette reads text, surfaces and actions from the active material', async () => {
  const css = await read('studio-pro.css');
  for (const [consumer, semantic] of Object.entries({
    'pro-t1': 'ink-1', 'pro-t2': 'ink-2', 'pro-t3': 'ink-3', 'pro-card': 'surface-card',
    'pro-chrome': 'surface-rail', 'pro-pop': 'surface-float', 'pro-field': 'surface-sunken',
    'pro-primary': 'action-strong', 'pro-accent': 'brand', 'pro-ok': 'ok', 'pro-bad': 'danger',
  })) {
    assert.deepEqual([...css.matchAll(new RegExp('--' + consumer + ':\\s*([^;]+);', 'g'))]
      .map(match => match[1]), ['var(--' + semantic + ')'], consumer);
  }
});

test('the glass shell has a single inner highlight and leaves headings free to use the type scale', async () => {
  const optics = await read('studio-optics.css');
  for (const match of optics.matchAll(/--bevel-shadow:\s*([^;]+);/g)) {
    assert.ok((match[1].match(/inset/g) || []).length <= 1, 'multiple inset edges on the shell');
  }
  assert.doesNotMatch(optics, /font-weight:[^;]*!important/);
});

test('content stays opaque and flat while glass shells respond to material settings', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 240000,
}, async t => {
  const { page, origin } = await createStudioFixture(t);
  page.setDefaultTimeout(60000);
  const card = page.locator('.native-directory .plugin-card').first();
  await page.goto(origin + '/#home', {waitUntil:'domcontentloaded'});
  await card.waitFor();
  const blur = node => getComputedStyle(node).backdropFilter;
  const cardStyle = await card.evaluate(node => {
    const css = getComputedStyle(node);
    return [css.backdropFilter, css.backgroundColor, node.classList.contains('liquid-glass')];
  });
  assert.equal(cardStyle[0], 'none', 'directory cards must not sample their backdrop');
  assert.match(cardStyle[1], /^rgb\(/, 'cards paint an opaque color');
  assert.equal(cardStyle[2], false);
  assert.notEqual(await page.locator('.titlebar').evaluate(blur), 'none');
  assert.notEqual(await page.locator('.sidebar').evaluate(blur), 'none');
  await page.goto(origin + '/merchant#overview');
  await page.locator('#merchantContent .adm-kpi-card').first().waitFor();
  assert.equal(await page.locator('#merchantContent .adm-kpi-card').first().evaluate(blur), 'none');
  const dialog = page.locator('#themeDialog');
  await dialog.evaluate(node => node.showModal());
  const concentration = dialog.locator('#frost-opacity');
  const setOpacity = async key => {
    await concentration.press(key);
    return dialog.evaluate(node => getComputedStyle(node).backgroundColor);
  };
  assert.notEqual(await setOpacity('Home'), await setOpacity('End'), 'the glass concentration changes the dialog fill');
  assert.notEqual(await dialog.evaluate(blur), 'none');
  assert.equal(await dialog.locator('button.primary').evaluate(blur), 'none');
  const upload = dialog.locator('.studio-wallpaper-settings input[type=file]');
  await upload.setInputFiles({name:'pixel.png', mimeType:'image/png',
    buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/6V8AAAAASUVORK5CYII=', 'base64')});
  await page.waitForFunction(() => document.documentElement.hasAttribute('data-custom-wallpaper'));
  assert.match(await page.locator('.aurora-field').evaluate(node => getComputedStyle(node).backgroundImage), /blob:/);
  await dialog.locator('[data-wallpaper-reset]').click();
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-custom-wallpaper'));
  const wallpaper = await page.locator('.aurora-field').evaluate(node => getComputedStyle(node).backgroundImage);
  assert.match(wallpaper, /at 12% -8%/);
  assert.match(wallpaper, /at 92% 108%/);
});
