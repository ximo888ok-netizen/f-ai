import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';

const cases = [
  ['text', 'chat-completions', '商户对话'],
  ['image', 'openai-images', '商户图像'],
  ['video', 'wan3-video', '商户视频'],
  ['embedding', 'openai-embeddings', '商户向量'],
  ['rerank', 'cohere-rerank', '商户重排'],
  ['transcription', 'openai-transcription', '商户转写'],
  ['speech', 'openai-speech', '商户语音'],
];
const memberForms = {
  image:['desk/image/advanced','.quick-image-form'], video:['desk/video/prompt','[data-form=video-prompt]'],
  embedding:['create/models/model.embed','[data-form=task]'], rerank:['create/models/model.rerank','[data-form=task]'],
  transcription:['create/models/model.transcribe','[data-form=task]'], speech:['create/models/model.speech','[data-form=task]'],
};

function environment(t, name, value) {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

async function memberTab({ app, api, browser, workspace, origin }) {
  const email = randomUUID() + '@example.test';
  const registered = await app.inject({ method:'POST', url:'/v1/auth/register', payload:await registrationPayload(app, {
    type:'personal', displayName:'模型成员', email, password:'isolated-models-pass',
  }) });
  assert.equal(registered.statusCode, 201, registered.body);
  const member = registered.json();
  const invite = await api('POST', '/v1/invitations', { email, role:'member' });
  const joined = await app.inject({ method:'POST', url:'/v1/invitations/accept',
    headers:{ authorization:'Bearer ' + member.token }, payload:{token:invite.token} });
  assert.equal(joined.statusCode, 200, joined.body);
  const context = await browser.newContext({reducedMotion:'reduce'});
  await seedStudioSession(context, origin, member.token, workspace);
  const tab = await context.newPage();
  tab.setDefaultTimeout(30000);
  return { tab, accountId:member.account.id };
}

test('owner registers all seven model types and members select their workspace models',
  { skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout:360000 }, async t => {
    const secret = randomBytes(32).toString('hex');
    const probes = [];
    const upstream = createServer((req, res) => {
      probes.push([req.method, req.url, req.headers.authorization === 'Bearer ' + secret]);
      res.writeHead(200, { 'content-type':'application/json' }).end(JSON.stringify({ data:[{ id:'upstream-text' }] }));
    });
    await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => upstream.close(resolve)));
    const address = 'http://127.0.0.1:' + upstream.address().port;
    environment(t, 'FAI_MERCHANT_MODEL_KEY', randomBytes(32).toString('base64'));
    environment(t, 'FAI_MERCHANT_MODEL_TRUSTED_ORIGINS', address);
    const fixture = await createStudioFixture(t);
    const { page, open, act, api, origin } = fixture;
    page.setDefaultTimeout(30000);
    const { tab, accountId } = await memberTab(fixture);
    tab.on('pageerror', error => t.diagnostic('成员工作台脚本错误 ' + error.message));
    tab.on('response', response => {
      if (response.status() >= 400) t.diagnostic('成员工作台 ' + response.status() + ' ' + new URL(response.url()).pathname);
    });
    await tab.goto(origin + '/merchant#models');
    await tab.getByText('当前账号没有管理权限').waitFor();
    await tab.goto(origin + '/#chat/new');
    await tab.locator('.composer-model').waitFor();
    await tab.getByRole('button', { name:'暂无可用模型', exact:true }).waitFor();

    // A failed options read must leave the existing directory usable and prevent writes.
    const optionRoute = '**/v1/merchant/models/options';
    await page.route(optionRoute, route => route.abort());
    await open('/merchant#models', '.admin-shell');
    const add = page.getByRole('button', { name:'添加模型', exact:true });
    assert.equal(await add.isDisabled(), true);
    await page.getByText('无法读取模型类型与协议，请重新读取。').waitFor();
    await page.unroute(optionRoute);
    await page.getByRole('button', { name:'重新读取' }).click();
    await page.setViewportSize({width:390, height:720});
    await add.click();
    const dialog = page.getByRole('dialog', { name:'添加模型' });
    const kindField = dialog.getByLabel('模型类型');
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390 && bounds.y >= 0 && bounds.y + bounds.height <= 721);
    assert.deepEqual((await kindField.locator('option').evaluateAll(list => list.map(x => x.value))).sort(),
      cases.map(([kind]) => kind).sort());
    assert.equal(await kindField.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.equal(await add.evaluate(el => el === document.activeElement), true);
    await page.setViewportSize({width:1200, height:900});

    const fill = async (kind, protocol, label, alias = 'byo-' + kind) => {
      await kindField.selectOption(kind);
      await dialog.getByLabel('接入协议').selectOption(protocol);
      await dialog.getByLabel('显示名称').fill(label);
      await dialog.getByLabel('模型别名').fill(alias);
      await dialog.getByLabel('上游模型 ID').fill('upstream-' + kind);
      await dialog.getByLabel('API 基础地址').fill(address + '/v1');
      const password = dialog.getByLabel('API 密钥');
      assert.equal(await password.getAttribute('type'), 'password');
      await password.fill(secret);
      assert.equal((await dialog.innerText()).includes(secret), false);
    };
    for (const [kind, protocol, label] of cases) {
      const media = kind === 'image' || kind === 'video';
      let memberForm;
      if (kind !== 'text') {
        const [route, selector] = memberForms[kind];
        await tab.goto(origin + '/#' + route);
        memberForm = tab.locator(selector);
        await memberForm.waitFor();
        if (media) await memberForm.locator('[name=prompt]').fill('成员正在编辑的提示词');
      }
      await page.bringToFront();
      await add.click();
      await fill(kind, protocol, label);
      const stream = dialog.getByLabel('流式输出对话回复');
      const probe = dialog.getByLabel('允许通过模型列表测试连通性');
      assert.equal(await stream.count(), Number(kind === 'text'));
      assert.equal(await probe.count(), Number(kind === 'text' || kind === 'image'));
      if (kind === 'text') {
        await probe.check();
        await stream.check();
        await dialog.getByLabel('接入协议').selectOption('cohere-chat');
        assert.equal(await dialog.getByRole('checkbox').count(), 0);
        await dialog.getByLabel('接入协议').selectOption(protocol);
        await probe.check();
      }
      const response = await act(label, dialog.getByRole('button', {name:'保存模型'}),
        { method:'POST', path:'/v1/merchant/models', status:201 });
      assert.equal((await response.text()).includes(secret), false);
      await dialog.waitFor({state:'detached'});
      const row = page.getByRole('row').filter({ hasText:label });
      await row.getByRole('switch', { name:'启用模型 byo-' + kind }).waitFor();
      await tab.bringToFront();
      await tab.evaluate(() => window.dispatchEvent(new Event('focus')));
      if (media) {
        const refresh = tab.getByRole('button', {name:'模型目录有更新 · 重新读取', exact:true});
        await refresh.waitFor();
        assert.equal(await memberForm.locator('[name=prompt]').inputValue(), '成员正在编辑的提示词');
        await refresh.click();
      }
      if (kind === 'text') {
        await row.getByText('未验证').waitFor();
        await row.locator('summary').click();
        await row.getByText('来源 商户添加').waitFor();
        await tab.locator('[data-model-id="byo-text"]').waitFor({ state:'attached' });
        assert.equal(probes.length, 0, 'saving a configuration must not probe the provider');
        await act('验证已保存的模型凭据', row.getByRole('button', { name:'测试连通性' }),
          { method:'POST', path:'/v1/merchant/connections/model/byo-text/check' });
        await page.getByRole('row').filter({ hasText:label }).getByText('连通', { exact:true }).waitFor();
      } else {
        const choice = kind === 'video' ? memberForm.locator('input[name=videoModel][value=byo-video]') :
          memberForm.locator('select[name=modelId] option[value="byo-' + kind + '"]');
        await choice.waitFor({state:'attached'});
        if (kind === 'video') assert.equal(await choice.isChecked(), true);
        else {
          const picker = memberForm.locator('[name=modelId]');
          await picker.selectOption('byo-' + kind);
          assert.equal(await picker.inputValue(), 'byo-' + kind);
          assert.ok((await choice.textContent()).includes(label));
        }
        if (media) assert.equal(await memberForm.locator('[name=prompt]').inputValue(), '成员正在编辑的提示词');
      }
    }
    assert.deepEqual(probes, [['GET','/v1/models',true]]);
    await add.click();
    await fill('text', 'chat-completions', '重名的其他模型');
    await act('重复别名', dialog.getByRole('button', { name:'保存模型' }),
      { method:'POST', path:'/v1/merchant/models', status:409 });
    await dialog.getByRole('alert').filter({ hasText:'别名已被占用' }).waitFor();
    await dialog.getByRole('button', {name:'取消'}).click();
    const browserState = await page.evaluate(() => document.body.innerText +
      JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
    assert.equal(browserState.includes(secret), false);
    assert.equal(await page.locator('input[name=apiKey]').count(), 0);

    await api('PATCH', '/v1/members/' + accountId, { role:'admin' });
    await tab.goto(origin + '/merchant#models');
    await tab.getByRole('table').getByText('商户语音').waitFor();
    assert.equal(await tab.getByRole('button', {name:'添加模型'}).count(), 0);
    assert.equal(await tab.getByRole('switch').count(), 0);
    assert.equal(await tab.getByRole('button', {name:'测试连通性'}).count(), 0);

    delete process.env.FAI_MERCHANT_MODEL_KEY;
    await open('/merchant#models', '.admin-shell');
    assert.equal(await add.isDisabled(), true);
    await page.getByText('服务端尚未启用模型凭据存储，请联系服务管理员。').waitFor();
    const broken = page.getByRole('row').filter({hasText:'商户对话'});
    await broken.getByText('服务无法读取该模型配置，请联系服务管理员。').waitFor();
    assert.equal(await broken.getByRole('switch').isDisabled(), true);
  });
