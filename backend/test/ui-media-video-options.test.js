import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { installModels } from '../src/models.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('video steps use configured controls and submit the selected options through the task API', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 150000,
}, async t => {
  const spec = { ratios: ['21:9'], resolutions: ['720p', '1080p'], durations: [5, 12, 24], audio: true };
  const mapping = { kind: 'video', createPath: 'render', outputPath: 'url', outputFormat: 'url',
    body: { params: { $from: 'parameters' }, refs: { $from: 'assets' } } };
  const definition = { id: 'configured-video', model: 'local-render', protocol: 'json-http', baseUrl: 'http://localhost:4321',
    mapping, capabilities: ['video.compose', 'video.from-image', 'video.reference'],
    videoOptions: { text: spec, frame: { ratios: [], resolutions: ['720p'], durations: [5], audio: false },
      reference: { ...spec, durations: [4, 8] } } };
  const { page, open, read, headers, app, act, api } = await createStudioFixture(t, { configureProviders: p => installModels(p, [definition]) });
  const frame = await api('POST', '/v1/assets', { name: '视频流程测试首帧.png', mediaType: 'image/png',
    dataBase64: createCanvas(64, 64).toBuffer('image/png').toString('base64'), source: '测试', purpose: '首帧流程' });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ url: 'https://media.example.test/unit.mp4' }));
  const form = page.locator('[data-form=video-prompt]'), steps = page.locator('[data-dual-workflow=video]');
  await open('desk/video', form);
  assert.deepEqual((await read('/v1/models')).items.find(m => m.id === definition.id).videoOptions, definition.videoOptions);
  const step = i => steps.locator('[data-dual-step="' + i + '"]').click();
  const action = name => act('视频工作流：' + name, steps.getByRole('button', { name, exact: true }));
  const escape = () => page.keyboard.press('Escape');
  const pop = key => act('打开视频参数 ' + key, form.locator('[popovertarget=video-' + key + ']'));
  const check = (name, value) => form.locator('[name=' + name + '][value="' + value + '"]').check();
  await step(1);
  await action('选择生成方式');
  await check('inputType', 'reference');
  await escape();
  await pop('length');
  assert.deepEqual(await form.locator('select[name=durationChoice] option').allTextContents(), ['4 秒', '8 秒']);
  await escape();
  await pop('input');
  await check('inputType', 'text');
  await escape();
  await step(2);
  await action('编辑创作要求');
  await form.locator('[name=prompt]').fill('摄影机缓慢推进。');
  await step(3);
  await action('选择模型');
  assert.equal(await form.locator('[name=videoModel][value=' + definition.id + ']').isChecked(), true);
  await escape();
  await action('画幅与清晰度');
  await check('ratio', '21:9');
  await check('resolution', '1080p');
  await escape();
  await action('视频时长');
  await form.locator('[name=defaultDuration]').uncheck();
  await form.locator('[name=durationChoice]').selectOption('24');
  await escape();
  await action('声音');
  await check('generateAudio', 'false');
  await escape();
  const rejected = await app.inject({ method: 'POST', url: '/v1/tasks', headers, payload: {
    capabilityId: 'video.compose', modelId: definition.id, mode: 'workflow', parameters: { prompt: 'bad', options: { durationSeconds: 7 } },
    idempotencyKey: crypto.randomUUID(),
  } });
  assert.equal(rejected.statusCode, 400);
  await step(4);
  const next = steps.locator('[data-dual-next]'), status = steps.locator('#video-step-status');
  assert.equal(await next.isEnabled(), true);
  assert.equal(await status.innerText(), '');
  const taskApi = { method: 'POST', path: '/v1/tasks', status: 202 };
  const response = await act('确认视频设置后提交', next, taskApi);
  assert.deepEqual(response.request().postDataJSON().parameters, { prompt: '摄影机缓慢推进。', ratio: '21:9',
    options: { durationSeconds: 24, resolution: '1080p', generateAudio: false } });
  const task = await response.json();
  await page.waitForURL(url => url.hash === '#tasks/' + task.id);
  await page.getByText('实际结果', { exact: true }).waitFor();
  assert.equal((await read('/v1/tasks/' + task.id)).state, 'succeeded');
  await open('desk/video', form);
  await pop('ratio');
  await check('resolution', '1080p');
  await escape();
  await pop('input');
  await check('inputType', 'frame');
  await escape();
  await pop('input');
  assert.equal(await form.locator('[name=inputType][value=frame]').isChecked(), true);
  await escape();
  assert.equal(await form.locator('[name=resolution]:checked').inputValue(), '');
  assert.equal(await form.locator('[name=generateAudio]').count(), 0);
  assert.equal(await form.locator('[name=ratio]').count(), 0);
  await form.locator('[name=prompt]').fill('展示商品正面和杯口。');
  await step(4);
  assert.equal(await next.isDisabled(), true);
  assert.equal(await next.getAttribute('aria-describedby'), 'video-step-status');
  assert.equal(await status.innerText(), '请选择一张首帧图片。');
  await step(1);
  await action('选择素材');
  await form.locator('[data-video-asset-picker]').selectOption(frame.id);
  await step(4);
  assert.equal(await next.isEnabled(), true);
  assert.equal(await next.getAttribute('aria-describedby'), null);
  assert.equal(await status.innerText(), '');
  const frameRequest = await act('选好首帧后提交视频', next, taskApi);
  const frameTask = await frameRequest.json();
  assert.equal(frameTask.capabilityId, 'video.from-image');
  assert.deepEqual(frameRequest.request().postDataJSON().parameters.assetIds, [frame.id]);
  await page.waitForURL(url => url.hash === '#tasks/' + frameTask.id);
  await page.getByText('实际结果', { exact: true }).waitFor();
  const stored = await read('/v1/tasks/' + frameTask.id);
  assert.equal(stored.state, 'succeeded');
  assert.equal(stored.result.type, 'video');
});
