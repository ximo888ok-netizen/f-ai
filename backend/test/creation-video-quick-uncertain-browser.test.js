import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { ProviderError } from '../src/providers.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('video quick keeps uncertain script and video tasks and only submits changed inputs', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 180000,
}, async t => {
  const { page, open, act, read } = await createStudioFixture(t, { configureProviders(providers) {
    providers.set('gateway', {
      supports: capability => ['model.chat', 'video.from-image'].includes(capability.id),
      run: async (_task, { capabilityId, parameters }) => {
        if (capabilityId === 'model.chat' && !parameters.messages.at(-1).content.includes('回转镜头')) {
          throw new ProviderError('PROVIDER_OUTCOME_UNKNOWN');
        }
        if (capabilityId === 'model.chat') return { type: 'text', text: '拍摄商品外观。' };
        if (parameters.prompt === '拍摄商品外观。') throw new ProviderError('PROVIDER_OUTCOME_UNKNOWN');
        return { type: 'video', url: 'https://example.test/result.mp4' };
      },
    });
  } });
  page.setDefaultTimeout(45000);
  const quick = page.locator('[data-video-quick]');
  const status = quick.locator('[data-video-quick-status]');
  const submit = quick.locator('button[type=submit]');
  const notes = quick.locator('[name=notes]');
  const script = quick.locator('[data-video-quick-script-text]');
  await open('desk/video/quick', quick);
  await quick.locator('[data-video-quick-file]').setInputFiles({ name: '商品.png', mimeType: 'image/png',
    buffer: createCanvas(32, 32).toBuffer('image/png') });
  await notes.fill('静止镜头');
  const send = label => act(label, submit, { method: 'POST', path: '/v1/tasks' }).then(r => r.json());
  const firstPlan = await send('提交结果待核实的脚本');
  await status.getByText(/脚本.*待核实/).waitFor({ timeout: 20000 });
  assert.equal(await quick.getByRole('link', { name: '查看脚本任务' }).getAttribute('href'), '#tasks/' + firstPlan.id);
  assert.equal(await submit.isDisabled(), true);
  await notes.fill('回转镜头');
  await send('另行提交修改过的脚本要求');
  await script.waitFor({ timeout: 20000 });
  const firstVideo = await send('提交结果待核实的视频');
  await status.getByText(/视频.*待核实/).waitFor({ timeout: 20000 });
  const videoLink = quick.getByRole('link', { name: '查看视频任务与下载' });
  assert.equal(await videoLink.getAttribute('href'), '#tasks/' + firstVideo.id);
  assert.equal(await submit.isDisabled(), true);
  await script.fill('拍摄商品细节。');
  assert.equal(await submit.isEnabled(), true);
  await script.fill('拍摄商品外观。');
  assert.equal(await submit.isDisabled(), true);
  assert.equal(await videoLink.getAttribute('href'), '#tasks/' + firstVideo.id);
  await script.fill('拍摄商品细节。');
  const newVideo = await send('另行提交修改过的成片脚本');
  assert.notEqual(newVideo.id, firstVideo.id);
  await quick.getByText('视频任务已完成', { exact: true }).waitFor({ timeout: 20000 });
  await notes.fill('静止镜头');
  await status.getByText(/脚本.*待核实/).waitFor();
  assert.equal(await quick.getByRole('link', { name: '查看脚本任务' }).getAttribute('href'), '#tasks/' + firstPlan.id);
  assert.equal(await submit.isDisabled(), true);
  assert.equal((await read('/v1/tasks')).items.length, 4);
});
