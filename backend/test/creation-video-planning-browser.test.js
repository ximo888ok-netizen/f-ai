import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { ProviderError } from '../src/providers.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('video prompt planning and director retain their original uncertain tasks', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 180000,
}, async t => {
  const { page, open, read } = await createStudioFixture(t, { configureProviders(providers) {
    providers.set('gateway', {
      supports: capability => ['model.chat', 'video.compose', 'video.from-image'].includes(capability.id),
      run: async () => { throw new ProviderError('PROVIDER_OUTCOME_UNKNOWN'); },
    });
  } });
  page.setDefaultTimeout(35000);
  const prompt = page.locator('[data-video-prompt]');
  await open('desk/video/prompt', prompt);
  await prompt.locator('[data-video-mode=plan]').click();
  await prompt.locator('[name=prompt]').fill('给陶瓷杯规划一段自然光展示');

  const originalTask = async button => {
    const [response] = await Promise.all([page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/v1/tasks'), button.click()]);
    assert.equal(response.status(), 202);
    return (await response.json()).id;
  };
  const promptSubmit = prompt.locator('button[type=submit]');
  const planId = await originalTask(promptSubmit);
  await prompt.locator('[data-video-status]').filter({ hasText: '待核实' }).waitFor({ timeout: 20000 });
  assert.equal(await prompt.getByRole('link', { name: '查看编导任务' }).getAttribute('href'), '#tasks/' + planId);
  assert.equal(await promptSubmit.isDisabled(), true);

  const director = page.locator('[data-video-director]');
  await open('desk/video/director', director);
  await director.locator('[data-video-quick-file]').setInputFiles({ name: '商品图.png', mimeType: 'image/png',
    buffer: createCanvas(32, 32).toBuffer('image/png') });
  await director.locator('[name=notes]').fill('拍清楚陶瓷杯的釉面');
  const directorSubmit = director.locator('button[type=submit]');
  const directorId = await originalTask(directorSubmit);
  const directorStatus = director.locator('[data-director-status]');
  await directorStatus.filter({ hasText: '待核实' }).waitFor({ timeout: 20000 });
  const directorLink = director.getByRole('link', { name: '查看挖掘商品信息任务' });
  assert.equal(await directorLink.getAttribute('href'), '#tasks/' + directorId);
  assert.equal(await director.locator('[data-director-next]').isDisabled(), true);

  await director.locator('[data-director-reset]').click();
  await directorSubmit.click();
  await directorStatus.filter({ hasText: '待核实' }).waitFor();
  assert.equal(await directorLink.getAttribute('href'), '#tasks/' + directorId);
  assert.deepEqual(new Set((await read('/v1/tasks')).items.map(task => task.id)), new Set([planId, directorId]));
});
