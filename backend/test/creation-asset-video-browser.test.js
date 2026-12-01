import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('an owned image in asset details opens the current video quick page without starting a task', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 120000,
}, async t => {
  const { page, open, api, read } = await createStudioFixture(t);
  const source = await api('POST', '/v1/assets', {
    name: '待制作水杯.png', source: '隔离测试', purpose: '商品首帧',
    mediaType: 'image/png', dataBase64: createCanvas(48, 32).toBuffer('image/png').toString('base64'),
  });
  await open('assets/' + source.id, page.getByRole('heading', { name: source.name }));
  const before = await read('/v1/credits/wallet');
  const writes = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && new URL(request.url()).pathname.startsWith('/v1/')) writes.push(request.url());
  });

  await page.getByRole('link', { name: '作为首帧制作视频' }).click();
  const current = page.locator('[data-video-quick-cover][aria-pressed=true]');
  await current.waitFor();
  assert.equal(await current.getAttribute('data-video-quick-cover'), source.id);
  await page.locator('[data-video-quick-frame] img').waitFor();
  assert.deepEqual(writes, []);
  assert.deepEqual(await read('/v1/credits/wallet'), before);
});
