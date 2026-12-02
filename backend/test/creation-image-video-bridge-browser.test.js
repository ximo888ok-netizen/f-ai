import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createCanvas } from '@napi-rs/canvas';
import { GeneratedFile } from '../src/model-file.js';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { registrationPayload } from '../test-support/identity-fixture.js';

const options = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 240000 };
const route = 'desk/video/quick/asset/';
const frame = '[data-video-quick-frame] img';
const status = '[data-video-quick-status]';

test('an image result opens the calibrated PNG as an editable video starting point', options, async t => {
  const { page, open, read } = await createStudioFixture(t, { configureProviders(providers) {
    providers.set('model:bridge-image', {
      info: { id: 'bridge-image', model: 'Bridge image', kind: 'image', protocol: 'openai-images',
        streamText: false, capabilities: ['image.main-image'] },
      supports: capability => capability.id === 'image.main-image',
      run: async (_task, payload) => payload.parameters.prompt.includes('外链样例')
        ? { type:'image', url:'https://example.test/product.png' }
        : new GeneratedFile(createCanvas(64, 64).toBuffer('image/png'), 'image/png', {}),
    });
    providers.set('gateway', {
      supports: capability => ['model.chat', 'video.from-image'].includes(capability.id),
      run: async (_task, payload) => payload.capabilityId === 'model.chat'
        ? { type:'text', text:'镜头从商品全貌缓慢推进到细节。' }
        : { type:'video', url:'https://example.test/result.mp4' },
    });
  } });
  page.setDefaultTimeout(45000);
  const imageForm = page.locator('[data-image-mode=quick]');
  await open('desk/image/quick', imageForm);
  await imageForm.locator('[name=notes]').fill('白底商品图');
  await imageForm.locator('[data-quick-upload=products] input').setInputFiles(
    [32, 48].map(size => ({ name:'source-' + size + '.png', mimeType:'image/png',
      buffer:createCanvas(size, size).toBuffer('image/png') })));
  const batchResponse = page.waitForResponse(r => new URL(r.url()).pathname === '/v1/media/images/batches');
  await imageForm.locator('button[type=submit]').click();
  const final = (await (await batchResponse).json()).items[0];
  assert.equal(final.state, 'succeeded');
  const tasks = (await read('/v1/tasks')).items;
  const balance = await read('/v1/credits/wallet');
  assert.notEqual(final.assetId, tasks[0].result.assetId);
  const result = page.locator('.quick-result').first();
  await result.locator('.quick-result-image img').waitFor();
  const link = result.locator('a[href="#' + route + final.assetId + '"]');
  assert.equal(await link.count(), 1, 'displayed calibrated result has the video action');
  // The handoff must also work when the item falls outside the library query.
  await page.route('**/v1/assets?*', intercept => intercept.fulfill({json:{items:[]}}));
  const writes = [];
  page.on('request', r => { if (r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/v1/')) writes.push(r.url()); });
  const compare = result.getByRole('button', {name:'对照原图'});
  await compare.waitFor({timeout:6000});
  await compare.click();
  const dialog = page.getByRole('dialog', {name:'原图与成品对照'});
  const shownWidth = label => dialog.getByRole('img', {name:label, exact:true}).evaluate(img => img.naturalWidth);
  assert.equal(await shownWidth('source-32.png'), 32);
  assert.equal(await shownWidth('生成成品'), final.width);
  await dialog.getByRole('combobox', {name:'选择原图'}).selectOption({label:'source-48.png'});
  assert.equal(await shownWidth('source-48.png'), 48);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.ok(await compare.evaluate(button => document.activeElement === button));
  assert.equal(await imageForm.locator('[name=notes]').inputValue(), '白底商品图');
  assert.deepEqual(writes, []);
  const metadata = page.waitForResponse(r => new URL(r.url()).pathname === '/v1/assets/' + final.assetId);
  await link.click();
  assert.equal((await metadata).status(), 200);
  await page.locator(frame).waitFor();
  await page.waitForFunction(selector => document.querySelector(selector)?.naturalWidth > 0, frame);
  assert.equal(await page.locator(frame).evaluate(img => img.naturalWidth), final.width);
  assert.equal(await page.locator('[data-video-quick-cover][aria-pressed=true]').getAttribute('data-video-quick-cover'), final.assetId);
  const notes = page.locator('[data-video-quick] [name=notes]');
  assert.ok((await notes.inputValue()).trim());
  await notes.fill('慢慢拉远');
  assert.deepEqual(writes, []);
  assert.equal((await read('/v1/tasks')).items.length, tasks.length);
  assert.deepEqual(await read('/v1/credits/wallet'), balance);
  const button = page.locator('[data-video-quick] button[type=submit]');
  await button.click();
  const script = page.locator('[data-video-quick-script-text]');
  await script.fill('镜头从商品细节缓慢拉远。');
  const confirmed = page.waitForRequest(r => r.method() === 'POST' && new URL(r.url()).pathname === '/v1/tasks');
  await button.click();
  const body = (await confirmed).postDataJSON();
  assert.equal(body.capabilityId, 'video.from-image');
  assert.deepEqual(body.parameters.assetIds, [final.assetId]);
  assert.equal(body.parameters.prompt, await script.inputValue());
  await open('desk/image/quick', imageForm);
  await imageForm.locator('[name=notes]').fill('外链样例');
  await imageForm.locator('[data-quick-upload=products] input').setInputFiles({
    name:'external-source.png', mimeType:'image/png', buffer:createCanvas(32, 32).toBuffer('image/png'),
  });
  await imageForm.locator('button[type=submit]').click();
  await result.getByText('已生成外链图，实际尺寸由模型决定。').waitFor();
  assert.equal(await result.locator('a[href^="#' + route + '"]').count(), 0);
  assert.equal(await result.getByRole('button', {name:'对照原图'}).count(), 0);
  await imageForm.getByRole('button', {name:'移除 external-source.png'}).click();
  await imageForm.locator('[name=notes]').fill('无参考图');
  await imageForm.locator('button[type=submit]').click();
  await result.getByRole('link', {name:'作为首帧制作视频'}).waitFor();
  assert.equal(await result.getByRole('button', {name:'对照原图'}).count(), 0);
});

test('unusable handoff links leave the first frame empty and explain recovery', options, async t => {
  const { page, open, app, api } = await createStudioFixture(t);
  page.setDefaultTimeout(45000);
  const signup = await app.inject({method:'POST', url:'/v1/auth/register', payload:await registrationPayload(app, {
    email:randomUUID() + '@example.test', password:'synthetic-other-person', type:'personal', displayName:'其他用户',
  })});
  assert.equal(signup.statusCode, 201);
  const session = signup.json();
  const upload = await app.inject({method:'POST', url:'/v1/assets', headers:{
    authorization:'Bearer ' + session.token, 'x-workspace-id':session.workspaces[0].id,
  }, payload:{name:'other.png', source:'fixture', purpose:'fixture', mediaType:'image/png',
    dataBase64:createCanvas(32, 32).toBuffer('image/png').toString('base64')}});
  assert.equal(upload.statusCode, 201);
  const { id } = upload.json();
  const metaRequests = [];
  page.on('request', r => { if (new URL(r.url()).pathname === '/v1/assets/' + id) metaRequests.push(r); });
  const modelRead = Promise.withResolvers();
  await page.route(url => url.pathname === '/v1/models' && !url.search, r => modelRead.resolve(r), {times:1});
  for (const suffix of ['bad-id', id + '/extra', id]) {
    await open(route + suffix, '[data-video-quick]');
    const recovery = page.locator(status).filter({hasText:/首帧.*(无效|无法|不可用)|无法.*首帧/});
    await recovery.waitFor();
    if (suffix === 'bad-id') {
      await (await modelRead.promise).fulfill({json:{items:[{id:'handoff-model', name:'首帧模型', capabilities:['video.from-image']}]}});
      await page.locator('[data-video-quick] [name=modelId] option[value=handoff-model]').waitFor({state:'attached'});
      assert.equal(await recovery.count(), 1, 'Refreshing model choices must preserve the first-frame recovery message');
    }
    assert.equal(await page.locator(frame).count(), 0);
  }
  assert.equal(metaRequests.length, 1);
  await page.route('**/v1/assets/' + id, r => r.fulfill({json:{id, name:'movie.mp4', mediaType:'video/mp4'}}));
  await open(route + id, '[data-video-quick]');
  await page.locator(status).filter({hasText:/PNG.*JPEG/}).waitFor();
  assert.equal(await page.locator(frame).count(), 0);

  const image = createCanvas(32, 32).toBuffer('image/png');
  const owned = await api('POST', '/v1/assets', {name:'owned.png', source:'fixture', purpose:'fixture',
    mediaType:'image/png', dataBase64:image.toString('base64')});
  const metadata = Promise.withResolvers();
  await page.route('**/v1/assets/' + owned.id, r => metadata.resolve(r));
  await open(route + owned.id, '[data-video-quick]');
  const pending = await metadata.promise;
  await page.locator('[data-video-quick-file]').setInputFiles({name:'chosen.png', mimeType:'image/png', buffer:image});
  await page.evaluate(() => performance.clearMeasures('studio-route:desk'));
  await pending.continue();
  // Route completion occurs after the late metadata and its frame-selection checks.
  await page.waitForFunction(name => performance.getEntriesByName(name).length > 0, 'studio-route:desk', {timeout:45000});
  assert.equal(await page.locator('[data-video-quick-cover]').count(), 1);
  assert.equal(await page.locator(frame).getAttribute('alt'), '首帧：chosen.png');
  assert.equal(await page.locator('[data-video-quick] [name=notes]').inputValue(), '');
});
