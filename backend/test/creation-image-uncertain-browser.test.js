import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { ProviderError } from '../src/providers.js';

test('repeating the same quick image brief retains a task whose provider outcome is unknown', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 150000,
}, async t => {
  const { page, open, read } = await createStudioFixture(t, { configureProviders(providers) {
    providers.set('gateway', {
      supports: capability => capability.id === 'image.main-image',
      run: async () => { throw new ProviderError('PROVIDER_OUTCOME_UNKNOWN'); },
    });
  } });
  page.setDefaultTimeout(45000);
  const form = page.locator('[data-image-mode=quick]');
  await open('desk/image/quick', form);
  await form.locator('[name=notes]').fill('反光玻璃杯主图');
  const submits = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/v1/tasks') submits.push(request);
  });
  const button = form.locator('button[type=submit]');
  await button.click();
  const card = page.locator('.quick-result');
  await card.getByRole('status').filter({ hasText: '服务商未确认' }).waitFor({ timeout: 20000 });
  const [original] = (await read('/v1/tasks')).items;
  assert.equal(original.errorCode, 'PROVIDER_OUTCOME_UNKNOWN');
  const balance = await read('/v1/credits/wallet');

  await button.click();
  await form.locator('[data-quick-status]').filter({ hasText: '服务商未确认' }).waitFor();
  assert.match(await card.getByRole('status').textContent(), /待核实/);
  assert.equal(await card.getByRole('link', { name: '查看任务' }).getAttribute('href'), '#tasks/' + original.id);
  assert.equal(submits.length, 1);
  assert.deepEqual((await read('/v1/tasks')).items.map(task => task.id), [original.id]);
  assert.deepEqual(await read('/v1/credits/wallet'), balance);
});
