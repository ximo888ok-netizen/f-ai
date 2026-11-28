import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

function contrast(first, second) {
  function luminance(hex) {
    const [red, green, blue] = hex.slice(1).match(/../g).map(value => {
      const s = parseInt(value, 16) / 255;
      return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
    });
    return .2126 * red + .7152 * green + .0722 * blue;
  }
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

test('login appearance exposes readable image comparisons and native theme choices', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 120000,
}, async t => {
  const { newContext, origin } = await createStudioFixture(t, { credits: 0 });
  const context = await newContext(null);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(origin + '/?theme=glass&mode=light');
  const stage = page.locator('[data-entry-scene]');
  const captcha = page.getByLabel('图形验证码', { exact: true });
  await stage.waitFor();
  await page.locator('[data-captcha-image]:visible').waitFor();
  assert.equal(await captcha.getAttribute('placeholder'), '5 位数字');
  assert.equal(await captcha.getAttribute('maxlength'), '5');
  const [refreshed] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + '/v1/auth/captcha'),
    page.getByRole('button', { name: '刷新图形验证码', exact: true }).click(),
  ]);
  assert.equal(refreshed.status(), 200);
  await page.locator('[data-captcha-image]:visible').waitFor();
  t.diagnostic('UI action: 刷新登录页图形验证码 → GET /v1/auth/captcha 200');

  const reveal = page.getByRole('button', { name: '显示密码', exact: true });
  const password = page.getByLabel('密码', { exact: true });
  for (const [pressed, type] of [['true','text'], ['false','password']]) {
    await reveal.click();
    assert.equal(await reveal.getAttribute('aria-pressed'), pressed);
    assert.equal(await password.getAttribute('type'), type);
  }
  t.diagnostic('UI action: 切换密码可见状态');

  const track = page.locator('.head-themes').getByRole('radiogroup');
  const choices = [['黑曜玻璃', 'dark'], ['雾灰玻璃', 'gray'], ['银白玻璃', 'white']];
  await track.getByRole('radio').first().waitFor();
  assert.notEqual(await page.locator('html').getAttribute('data-matrix-static'), null);
  assert.equal(await track.locator('canvas').first().evaluate(el => getComputedStyle(el).visibility), 'hidden');
  assert.equal(await track.getByRole('radio').count(), choices.length);
  for (const [name, theme] of choices) {
    const radio = track.getByRole('radio', { name, exact: true });
    await radio.click();
    assert.equal(await radio.isChecked(), true);
    assert.equal(await track.locator('input:checked').count(), 1);
    assert.equal(await page.locator('html').getAttribute('data-material'), theme);
    const colors = await stage.evaluate(node => {
      const style = getComputedStyle(node);
      return ['--scene-ink', '--scene-background', '--scene-rim'].map(key => style.getPropertyValue(key).trim());
    });
    assert.ok(contrast(colors[0], colors[1]) >= 4.5);
    assert.ok(contrast(colors[0], colors[2]) >= 4.5);
    t.diagnostic('UI action: 点击' + name);
  }
  const white = track.getByRole('radio', { name: '银白玻璃' });
  const gray = track.getByRole('radio', { name: '雾灰玻璃' });
  const dark = track.getByRole('radio', { name: '黑曜玻璃' });
  await white.focus();
  await white.press('ArrowLeft');
  assert.equal(await gray.isChecked(), true);
  assert.equal(await page.locator('html').getAttribute('data-material'), 'gray');
  await gray.press('ArrowLeft');
  assert.equal(await dark.isChecked(), true);
  assert.equal(await page.locator('html').getAttribute('data-material'), 'dark');
  t.diagnostic('UI action: 键盘切换玻璃主题');

  const toggle = stage.getByRole('button', { name: '查看精修', exact: true });
  const art = stage.locator('.entry-scene-images');
  const state = stage.locator('[data-scene-state]');
  await art.hover();
  await page.waitForFunction(() => document.querySelector('[data-entry-scene]').hasAttribute('data-spot'));
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  assert.equal(await state.textContent(), '精修图');
  assert.equal(await stage.getAttribute('data-spot'), null);
  await toggle.press('Enter');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await state.textContent(), '原图');
  t.diagnostic('UI action: 鼠标预览局部精修、切换精修图并按键查看原图');

  for (const [width, height] of [[1440,900], [1280,720], [390,844], [360,740], [320,720]]) {
    await page.setViewportSize({ width, height });
    const suffix = width <= 899 ? '-compact.webp' : '-large.webp';
    await page.waitForFunction(value => [...document.querySelectorAll('[data-entry-scene] picture img')]
      .every(img => img.complete && img.naturalWidth > 0 && img.currentSrc.endsWith(value)), suffix);
    const bounds = await stage.evaluate(node => {
      const rect = selector => node.querySelector(selector).getBoundingClientRect().toJSON();
      const image = node.querySelector('.entry-scene-raw img');
      const imageRect = image.getBoundingClientRect();
      const frame = rect('.entry-scene-images');
      return {
        brand: rect('.entry-scene-brand'), frame, tools: rect('.entry-scene-tools'),
        crop: (frame.left - imageRect.left) / imageRect.width,
        scrollWidth: document.documentElement.scrollWidth,
      };
    });
    assert.ok(bounds.brand.bottom <= bounds.frame.top + 1, 'brand overlaps image at ' + width);
    assert.ok(bounds.frame.bottom <= bounds.tools.top + 1, 'controls overlap image at ' + width);
    assert.ok(bounds.frame.width > 0 && bounds.frame.height > 0, 'image frame collapsed at ' + width);
    assert.ok(bounds.crop >= (width <= 899 ? .54 : .43), 'text area must be cropped at ' + width +
      ' (measured ' + bounds.crop + ')');
    assert.ok(bounds.scrollWidth <= width, 'page overflows at ' + width);
    assert.ok((await toggle.boundingBox()).height >= 44, 'compare target too short at ' + width);
  }

  const modes = page.getByRole('navigation', { name: '账号入口' });
  await modes.getByRole('button', { name: '创建账号', exact: true }).click();
  assert.equal(await modes.getByRole('button', { name: '创建账号' }).getAttribute('aria-current'), 'page');
  const details = page.locator('[data-details]');
  await details.locator('[name=username]').fill('layout_user');
  await details.locator('[name=password]').fill('synthetic-login-fixture');
  await details.locator('[name=email]').fill('layout@example.test');
  await details.locator('[name=phone]').fill('+12025550174');
  await page.getByRole('button', { name: '下一步', exact: true }).click();
  await page.locator('[data-verification] [name=phoneCode]').waitFor();
  await page.getByRole('button', { name: '上一步', exact: true }).click();
  await details.waitFor();
  assert.equal(await details.locator('[name=email]').inputValue(), 'layout@example.test');
  await modes.getByRole('button', { name: '密码登录', exact: true }).click();
  await stage.waitFor();
  t.diagnostic('UI action: 进入注册、返回修改并切换回登录');
});
