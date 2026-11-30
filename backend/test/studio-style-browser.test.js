import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { join } from 'node:path';
import { migrate } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';

const playwrightPath = process.env.FAI_TEST_PLAYWRIGHT_PATH;

function watchStudio(t, page) {
  page.on('pageerror', error => t.diagnostic(error.message));
  page.on('response', response => {
    if (response.status() >= 400 && new URL(response.url()).pathname.startsWith('/studio/')) {
      t.diagnostic(response.status() + ' ' + response.url());
    }
  });
}

async function studio(t) {
  const db = new PGlite();
  let app, browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally {
      try { await app?.close(); }
      finally { await db.close(); }
    }
  });
  await migrate(db);
  app = await buildAuthTestApp({ db, providers: createProviders(), shops: new Map() });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const registration = await app.inject({
    method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, {
      email: randomUUID() + '@example.test', password: 'appearance-test-only',
      type: 'enterprise', workspaceName: '外观验证', displayName: '测试成员',
    }),
  });
  assert.equal(registration.statusCode, 201, registration.body);
  const { token, workspaces } = registration.json();
  const workspace = workspaces.find(item => item.kind === 'enterprise').id;
  const headers = { authorization: 'Bearer ' + token, 'x-workspace-id': workspace };
  return {
    app, headers, origin,
    async context(viewport) {
      browser ??= await createRequire(import.meta.url)(playwrightPath).chromium.launch({ channel: 'chrome' });
      const context = await browser.newContext({ reducedMotion: 'reduce', viewport });
      await seedStudioSession(context, origin, token, workspace);
      return context;
    },
  };
}

test('the settings API saves an allowed appearance style and rejects an unknown style', async t => {
  const { app, headers } = await studio(t);
  const path = '/v1/settings';
  const change = await app.inject({ method: 'PATCH', url: path, headers, payload: { studioStyle: 'pro' } });
  assert.equal(change.statusCode, 200, change.body);
  const bad = await app.inject({ method: 'PATCH', url: path, headers, payload: { studioStyle: 'unknown' } });
  assert.equal(bad.statusCode, 400, bad.body);
  const read = await app.inject({ method: 'GET', url: path, headers });
  assert.equal(read.json().preferences.studioStyle, 'pro');
});

test('Chrome keeps the selected workbench style after reload and in the merchant settings', {
  skip: !playwrightPath, timeout: 90000,
}, async t => {
  const { context, origin } = await studio(t);
  const browser = await context({ width: 1366, height: 768 });
  const page = await browser.newPage();
  watchStudio(t, page);
  await page.goto(origin + '/#settings', { waitUntil: 'domcontentloaded' });
  const business = page.getByRole('button', { name: '商务（更省电）', exact: true });
  await business.waitFor();
  assert.equal(await page.locator('html').getAttribute('data-style'), 'glass');
  const save = page.waitForResponse(response => response.request().method() === 'PATCH' &&
    new URL(response.url()).pathname === '/v1/settings');
  await business.focus();
  await business.press('Enter');
  assert.equal((await save).status(), 200);
  assert.equal(await page.locator('html').getAttribute('data-style'), 'pro');
  assert.equal(await business.getAttribute('aria-pressed'), 'true');
  await page.reload();
  await business.waitFor();
  assert.equal(await business.getAttribute('aria-pressed'), 'true');
  const merchant = await browser.newPage();
  watchStudio(t, merchant);
  await merchant.goto(origin + '/merchant', { waitUntil: 'domcontentloaded' });
  await merchant.locator('[data-theme-open]').click();
  assert.equal(await merchant.getByRole('button', { name: '商务（更省电）', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await merchant.locator('.merchant-layout').evaluate(node => getComputedStyle(node).backdropFilter), 'none');
  await merchant.keyboard.press('Escape');
  assert.equal(await merchant.locator('#themeDialog').getAttribute('open'), null);
});

const luminance = rgb => rgb.map(byte => {
  const channel = byte / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}).reduce((sum, channel, i) => sum + [0.2126, 0.7152, 0.0722][i] * channel, 0);

function contrast(color, backdrop) {
  const alpha = color[3] / 255;
  const foreground = backdrop.map((channel, i) => alpha * color[i] + (1 - alpha) * channel);
  const [lo, hi] = [luminance(foreground), luminance(backdrop)].sort((a, b) => a - b);
  return (hi + 0.05) / (lo + 0.05);
}

async function renderedContrast(page, selector) {
  const nodes = await page.locator(selector).evaluateAll(elements => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    return elements.flatMap(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = [...range.getClientRects()].filter(rect =>
        rect.width && rect.height && rect.x >= 0 && rect.right <= innerWidth && rect.y >= 0 && rect.bottom <= innerHeight
      ).map(rect => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }));
      if (!lines.length) return [];
      const { color, fontSize } = getComputedStyle(element);
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      element.setAttribute('data-contrast-audit', '');
      return [{
        text: element.textContent.trim().slice(0, 36),
        color: Array.from(context.getImageData(0, 0, 1, 1).data),
        fontSize: parseFloat(fontSize), lines,
      }];
    });
  });
  const hidden = await page.addStyleTag({ content: '[data-contrast-audit] { -webkit-text-fill-color: transparent !important; text-shadow: none !important; }' });
  let image;
  try { image = await loadImage(await page.screenshot({ scale: 'css', animations: 'disabled' })); }
  finally {
    await hidden.evaluate(node => node.remove());
    await page.locator('[data-contrast-audit]').evaluateAll(elements => {
      for (const element of elements) element.removeAttribute('data-contrast-audit');
    });
  }
  const context = createCanvas(image.width, image.height).getContext('2d');
  context.drawImage(image, 0, 0);
  return nodes.map(({ text, color, fontSize, lines }) => {
    const ratios = lines.flatMap(({ x, y, width, height }) => [0.2, 0.5, 0.8].map(fraction => {
      const pixel = context.getImageData(Math.floor(x + width * fraction), Math.floor(y + height / 2), 1, 1);
      return contrast(color, Array.from(pixel.data).slice(0, 3));
    }));
    return { text, fontSize, ratio: Math.min(...ratios) };
  });
}

test('rendered Studio descriptions pass contrast and font size checks on glass and business surfaces', {
  skip: !playwrightPath, timeout: 120000,
}, async t => {
  const { context, origin } = await studio(t);
  const session = await context({ width: 1366, height: 768 });
  const page = await session.newPage();
  const merchant = await session.newPage();
  watchStudio(t, page);
  watchStudio(t, merchant);
  await page.goto(origin + '/#home', { waitUntil: 'domcontentloaded' });
  await page.locator('#commerce-directory .plugin-desc').first().waitFor();
  await merchant.goto(origin + '/merchant#overview', { waitUntil: 'domcontentloaded' });
  await merchant.locator('#merchantContent h1').waitFor();
  await Promise.all([page.evaluate(() => document.fonts.ready), merchant.evaluate(() => document.fonts.ready)]);
  const screenshots = process.env.FAI_STUDIO_STYLE_SCREENSHOTS;
  const failures = [];
  const settings = [
    ['white', 'glass', 'light'],
    ['gray', 'noir', 'dark'],
    ['dark', 'glass', 'dark'],
  ];
  for (const style of ['glass', 'pro']) {
    for (const [material, theme, scheme] of settings) {
      for (const [surface, tab, selector] of [
        ['workbench', page, '#commerce-directory :is(.hero-desc, .plugin-desc, .metric-chip-lbl)'],
        ['merchant', merchant, '#merchantContent :is(.live-title p, .adm-muted), #merchantRole'],
      ]) {
        await tab.evaluate(({ style, theme, scheme }) => {
          window.applyStudioStyle(style);
          window.applyStudioTheme(theme, scheme);
        }, { style, theme, scheme });
        assert.equal(await tab.locator('html').getAttribute('data-material'), material);
        const samples = await renderedContrast(tab, selector);
        const name = surface + '-' + style + '-' + material;
        assert.ok(samples.length > 1, name + ' requires more than one visible description');
        t.diagnostic(name + ' minimal contrast ' + Math.min(...samples.map(item => item.ratio)).toFixed(2) + ':1 across ' + samples.length + ' visible text items');
        for (const sample of samples) {
          if (sample.fontSize < 12 || sample.ratio < 4.5) failures.push({ name, ...sample });
        }
        if (screenshots) await tab.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' });
      }
    }
  }
  for (const [width, height] of [[911, 512], [1093, 614], [1366, 768], [1536, 864], [1920, 1080]]) {
    for (const tab of [page, merchant]) {
      await tab.setViewportSize({ width, height });
      const fits = await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      assert.ok(fits, new URL(tab.url()).pathname + ' overflows at ' + width + 'px');
    }
  }
  assert.deepEqual(failures, []);
});
