import { openSettings } from '../test-support/studio-menu.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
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

async function studio(t, { platformOperator = false } = {}) {
  const db = new PGlite();
  let app, browser, zoomContext;
  t.after(async () => {
    try { await zoomContext?.close(); await browser?.close(); }
    finally {
      try { await app?.close(); }
      finally { await db.close(); }
    }
  });
  await migrate(db);
  const platformOperatorIds = new Set();
  app = await buildAuthTestApp({ db, providers: createProviders(), shops: new Map(), platformOperatorIds });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const registration = await app.inject({
    method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, {
      email: randomUUID() + '@example.test', password: 'appearance-test-only',
      type: 'enterprise', workspaceName: '外观验证', displayName: '测试成员',
    }),
  });
  assert.equal(registration.statusCode, 201, registration.body);
  const { account, token, workspaces } = registration.json();
  if (platformOperator) platformOperatorIds.add(account.id);
  const workspace = workspaces.find(item => item.kind === 'enterprise').id;
  const headers = { authorization: 'Bearer ' + token, 'x-workspace-id': workspace };
  return {
    app, headers, origin,
    async context(viewport, nativeZoom = false) {
      const { chromium } = createRequire(import.meta.url)(playwrightPath);
      const options = { reducedMotion: 'reduce', viewport, deviceScaleFactor: 1 };
      let context;
      if (nativeZoom) {
        // Chrome's zoom preference is scoped to this temporary profile, which Playwright removes on close.
        zoomContext = await chromium.launchPersistentContext('', { channel: 'chrome', ...options });
        context = zoomContext;
      } else {
        browser ??= await chromium.launch({ channel: 'chrome' });
        context = await browser.newContext(options);
      }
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
  await merchant.locator('#merchantNav').waitFor();
  await openSettings(merchant);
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

async function settleAppearance(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const transitions = document.getAnimations().filter(animation => {
      const end = animation.effect?.getComputedTiming().endTime;
      return end > 0 && end <= 2000 && animation.playState === 'running';
    });
    await Promise.allSettled(transitions.map(animation => animation.finished));
  });
}

async function renderedContrast(page, selector) {
  const nodes = await page.locator(selector).evaluateAll(elements => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    return elements.flatMap(element => {
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return [];
      const placeholder = element.matches('input:placeholder-shown, textarea:placeholder-shown');
      const text = placeholder ? element.placeholder : element.textContent.trim();
      if (!text) return [];
      const style = getComputedStyle(element, placeholder ? '::placeholder' : null);
      const boxes = [];
      if (placeholder) {
        const box = element.getBoundingClientRect(), field = getComputedStyle(element);
        const x = box.left + parseFloat(field.borderLeftWidth) + parseFloat(field.paddingLeft);
        const width = box.right - x - parseFloat(field.paddingRight);
        context.font = style.fontSize + ' ' + style.fontFamily;
        const height = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
        const y = element.tagName === 'INPUT' ? box.top + (box.height - height) / 2 :
          box.top + parseFloat(field.borderTopWidth) + parseFloat(field.paddingTop);
        boxes.push(new DOMRect(x, y, Math.min(width, context.measureText(text).width), height));
      } else {
        const range = document.createRange();
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          if (!walker.currentNode.textContent.trim()) continue;
          range.selectNodeContents(walker.currentNode);
          boxes.push(...range.getClientRects());
        }
      }
      const lines = boxes.filter(rect =>
        rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.right <= innerWidth && rect.y >= 0 && rect.bottom <= innerHeight
      ).filter(rect => {
        const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return top && (element.contains(top) || top.contains(element));
      }).map(rect => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height }));
      if (!lines.length) return [];
      const { color, fontSize } = style;
      let opacity = placeholder ? Number(style.opacity) : 1;
      for (let parent = element; parent; parent = parent.parentElement) opacity *= Number(getComputedStyle(parent).opacity);
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      element.setAttribute('data-contrast-audit', '');
      return [{
        text: text.slice(0, 36),
        color: Array.from(context.getImageData(0, 0, 1, 1).data, (v, i) => i === 3 ? v * opacity : v),
        fontSize: parseFloat(fontSize), lines,
      }];
    });
  });
  const hidden = await page.addStyleTag({ content: '[data-contrast-audit], [data-contrast-audit]::placeholder { -webkit-text-fill-color: transparent !important; text-shadow: none !important; }' });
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
  const [width, height] = await page.evaluate(() => [innerWidth, innerHeight]);
  const scaleX = image.width / width, scaleY = image.height / height;
  return nodes.map(({ text, color, fontSize, lines }) => {
    const ratios = lines.flatMap(({ x, y, width, height }) => [0.2, 0.5, 0.8].map(fraction => {
      const pixel = context.getImageData(Math.floor((x + width * fraction) * scaleX), Math.floor((y + height / 2) * scaleY), 1, 1);
      const background = Array.from(pixel.data).slice(0, 3);
      return { ratio: contrast(color, background), background };
    }));
    return { text, fontSize, foreground: color, ...ratios.reduce((lowest, sample) => sample.ratio < lowest.ratio ? sample : lowest) };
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
  if (screenshots) await mkdir(screenshots, { recursive: true });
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
        ['merchant', merchant, '#merchantContent :is(.live-title p, .live-item .live-muted, .adm-muted)'],
      ]) {
        await tab.evaluate(({ style, theme, scheme }) => {
          window.applyStudioStyle(style);
          window.applyStudioTheme(theme, scheme);
        }, { style, theme, scheme });
        await settleAppearance(tab);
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

test('glass typography stays readable on the workbench, chat, products, image editor and both consoles', {
  skip: !playwrightPath, timeout: process.env.FAI_STUDIO_STYLE_SCREENSHOTS ? 1_200_000 : 240_000,
}, async t => {
  const { app, headers, context, origin } = await studio(t, { platformOperator: true });
  const product = await app.inject({ method: 'POST', url: '/v1/studio/products', headers,
    payload: { name: '陶瓷茶壶', sku: 'TEA-001', description: '白瓷茶具' } });
  assert.equal(product.statusCode, 201, product.body);
  const shots = process.env.FAI_STUDIO_STYLE_SCREENSHOTS;
  const session = await context({ width: 1280, height: 800 }, Boolean(shots));
  const page = await session.newPage();
  const zoomSettings = shots && await session.newPage();
  if (zoomSettings) {
    await zoomSettings.goto('chrome://settings/appearance', { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await mkdir(shots, { recursive: true });
  }
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /stylesheet|\.css\b|failed to decode downloaded font/i.test(message.text())) errors.push(message.text());
  });
  page.on('response', response => {
    if (response.request().resourceType() === 'stylesheet' && response.status() >= 400) errors.push(response.url());
  });
  page.on('requestfailed', request => {
    if (request.resourceType() === 'stylesheet' && request.failure()?.errorText !== 'net::ERR_ABORTED') errors.push(request.url());
  });
  const materials = [['white', 'glass', 'light'], ['gray', 'noir', 'dark'], ['dark', 'glass', 'dark']];
  const surfaces = [
    ['workbench', '/#home', '#commerce-directory .plugin-desc', '.hero-desc, .plugin-desc, .metric-chip-lbl'],
    ['chat', '/#chat/new', '#chatInput', '#chatInput, .agent-heading h1, .agent-starters button, [data-chat-scope]'],
    ['conversation', '/#chat/new', '#chatInput', '.agent-author, .agent-message-body p, #chatInput'],
    ['media-dialog', '/#chat/new', '#chatInput', '.agent-media-picker h2, .media-availability, .media-directions strong, .media-directions small, .media-guide-note'],
    ['products', '/#products', '[data-form=new-product]', '.live-item strong, .live-item p, .live-item a, .live-form label, input[placeholder]'],
    ['image', '/#desk/image', '.quick-image-form', '.quick-image-form label, .quick-image-form textarea[placeholder], [data-dual-prompt], [data-quick-cost], .quick-image-form .live-muted'],
    ['merchant', '/merchant#overview', '#merchantContent h1', '#merchantRole, #merchantContent .adm-muted, #merchantContent .adm-kpi-val'],
    ['platform', '/platform#overview', '#platformContent h1', '#platformOperator, #platformContent .live-muted, .platform-metrics dt, .platform-metrics dd, #platformContent .primary'],
  ];
  const cdp = await session.newCDPSession(page);
  const failures = [];
  function record(key, samples) {
    assert.ok(samples.length, key + ' expected visible text');
    t.diagnostic(key + ' minimum ' + Math.min(...samples.map(s => s.ratio)).toFixed(2) + ':1 (' + samples.length + ' text items)');
    for (const sample of samples) if (sample.ratio < 4.5) failures.push({ key, ...sample });
  }
  for (const [name, route, ready, textSelector] of surfaces) {
    await page.goto(origin + route, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.locator(ready).first().waitFor({ timeout: 30000 });
    if (name === 'conversation') {
      await page.locator('#chatInput').fill('查看最近任务');
      await page.getByRole('button', { name: '发送消息' }).click();
      await page.locator('.from-agent .agent-message-body p').first().waitFor();
    }
    if (name === 'media-dialog') {
      await page.locator('.agent-starters').getByRole('button', { name: '生成图片' }).click();
      await page.getByRole('dialog', { name: '选择图片创作方向' }).waitFor();
    }
    await settleAppearance(page);
    const typography = await page.evaluate(() => {
      const active = document.querySelector('.section-menu a[aria-current=page]');
      const activeTab = document.querySelector('.section-tabs a[aria-current=page]');
      const normal = active?.parentElement.querySelector('a:not([aria-current])');
      const button = document.querySelector('.agent-starters button, .adm-btn, button.primary');
      const kpi = document.querySelector('.adm-kpi-val');
      const weight = node => node && getComputedStyle(node).fontWeight;
      const hint = document.querySelector('#chatInput');
      const style = hint && getComputedStyle(hint, '::placeholder');
      return { family: getComputedStyle(document.body).fontFamily, active: weight(active), activeTab: weight(activeTab), normal: weight(normal),
        button: weight(button), kpi: weight(kpi), hint: style && [style.fontWeight, style.opacity] };
    });
    assert.match(typography.family, /Inter.*Microsoft YaHei UI.*Microsoft YaHei.*PingFang SC.*Noto Sans SC/, name);
    if (name === 'chat') {
      assert.deepEqual(typography.hint, ['400', '1']);
      assert.equal(typography.button, '500');
      assert.equal(typography.normal, '450');
      await cdp.send('DOM.enable');
      await cdp.send('CSS.enable');
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-agent-heading-label]' });
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      assert.ok(fonts.some(font => font.glyphCount > 0));
      t.diagnostic('Rendered chat heading fonts: ' + fonts.map(font => font.familyName).join(', '));
      const hasYaHei = await page.evaluate(async () => {
        try { await new FontFace('local-chinese-check', 'local("Microsoft YaHei UI"), local("Microsoft YaHei")').load(); return true; }
        catch { return false; }
      });
      if (hasYaHei) assert.ok(fonts.some(font => /Microsoft YaHei|微软雅黑/.test(font.familyName)));
      await page.locator('[data-agent-heading-label]').evaluate(async el => {
        el.style.fontFamily = '"Noto Sans SC", sans-serif';
        await document.fonts.load('16px "Noto Sans SC"', el.textContent);
      });
      const fallback = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      assert.ok(fallback.fonts.some(font => font.isCustomFont && font.glyphCount && /Noto Sans SC/i.test(font.familyName)));
      await page.locator('[data-agent-heading-label]').evaluate(el => el.style.removeProperty('font-family'));
    }
    if (name === 'chat' || name === 'merchant' || name === 'platform') {
      assert.equal(typography.active, '600', name + ' active section');
      assert.equal(typography.activeTab, '600', name + ' active tab');
    }
    if (typography.kpi) assert.equal(typography.kpi, '500', name);
    const matrix = shots && ['workbench', 'chat', 'products', 'image'].includes(name);
    const sizes = matrix ? [[1280,800,1],[1280,800,1.25],[390,844,1],[390,844,1.25],[1280,800,1.5]] : [[1280,800,1]];
    for (const [width, height, zoom] of sizes) {
      await page.setViewportSize({ width, height });
      if (zoomSettings) await zoomSettings.evaluate(value => chrome.settingsPrivate.setDefaultZoom(value), zoom);
      await page.waitForFunction(([px, factor]) =>
        Math.abs(innerWidth - px / factor) <= 1 && Math.abs(devicePixelRatio - factor) < 0.01, [width, zoom]);
      for (const motion of matrix && zoom !== 1.5 ? ['reduce', 'no-preference'] : ['reduce']) {
        await page.emulateMedia({ reducedMotion: motion });
        for (const [material, theme, scheme] of materials) {
          await page.evaluate(([theme, scheme]) => window.applyStudioTheme(theme, scheme), [theme, scheme]);
          await settleAppearance(page);
          assert.equal(await page.locator('html').getAttribute('data-material'), material);
          const key = [name, material, width, Math.round(100 * zoom), motion].join('-');
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), key + ' horizontal overflow');
          if (name === 'workbench' && width === 390) {
            const overlap = await page.evaluate(() => {
              const rect = selector => document.querySelector(selector).getBoundingClientRect();
              const intersects = (a, b) => a.width && b.width && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
              const brand = rect('.brand-mark');
              const label = document.createRange();
              label.selectNodeContents(document.querySelector('#profile > span:last-child'));
              const caption = label.getBoundingClientRect(), button = rect('#profile'), header = rect('.titlebar');
              return [...document.querySelector('.titlebar-right').children].some(el => intersects(brand, el.getBoundingClientRect())) ||
                caption.left < Math.max(button.left, header.left) - 1 || caption.right > Math.min(button.right, header.right) + 1 ||
                intersects(rect('.commerce-action'), rect('.commerce-metrics'));
            });
            assert.ok(!overlap, key + ' header controls and hero labels must not overlap');
          }
          if (shots) {
            const png = await page.screenshot({ path: join(shots, key + '.png'), timeout: 30000 });
            assert.ok(Math.abs(png.readUInt32BE(16) - width) <= 1 && Math.abs(png.readUInt32BE(20) - height) <= 1,
              key + ' screenshot dimensions must match the window');
          }
          const samples = await renderedContrast(page, textSelector + ', .section-menu a span, .section-tabs a, .menu-settings:not(:has(.account-avatar)), .menu-settings > span:not(.account-avatar), #connection, #topCreditText, .credit-unit');
          record(key, samples);
        }
      }
    }
    if (zoomSettings) await zoomSettings.evaluate(() => chrome.settingsPrivate.setDefaultZoom(1));
    await page.setViewportSize({ width: 1280, height: 800 });
    if (name === 'image') {
      const footer = page.locator('.quick-image-footer');
      await footer.scrollIntoViewIfNeeded();
      assert.ok(await footer.getByRole('button', { name: '生成主图' }).isDisabled());
      for (const [material, theme, scheme] of materials) {
        await page.evaluate(([theme, scheme]) => window.applyStudioTheme(theme, scheme), [theme, scheme]);
        await settleAppearance(page);
        const key = 'image-controls-' + material;
        const samples = await renderedContrast(page, '[data-quick-wallet], [data-quick-cost], [data-quick-status]');
        assert.ok(samples.some(s => s.text.includes('积分')), key);
        record(key, samples);
        if (shots) await page.screenshot({ path: join(shots, key + '.png') });
      }
    }
    if (name === 'conversation') {
      for (const [material, theme, scheme] of materials) {
        await page.evaluate(([theme, scheme]) => window.applyStudioTheme(theme, scheme), [theme, scheme]);
        await settleAppearance(page);
        await page.evaluate(async () => {
          const { toast } = await import('/studio/live.js');
          toast('测试草稿已保存', 'success');
          toast('测试草稿保存失败，请重试', 'error');
        });
        const notices = page.locator('.studio-notification');
        await notices.getByRole('alert').filter({ hasText: '保存失败' }).waitFor();
        await notices.getByRole('status').filter({ hasText: '已保存' }).waitFor();
        const samples = await renderedContrast(page, '.studio-notification p');
        const key = 'feedback-' + material;
        assert.equal(samples.length, 2, key);
        record(key, samples);
        if (shots) await page.screenshot({ path: join(shots, key + '.png') });
        await notices.getByRole('button').evaluateAll(buttons => buttons.forEach(button => button.click()));
      }
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
});
