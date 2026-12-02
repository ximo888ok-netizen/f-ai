import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { dispatchFeishuReply } from '../src/feishu-channel.js';
import { ProviderError } from '../src/model-http.js';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';

const options = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 240000 };

async function editingTab(page, route, formName, fieldName) {
  const tab = await page.context().newPage();
  await tab.goto(new URL('/merchant#'+route,page.url()).href,{waitUntil:'domcontentloaded'});
  const field = tab.locator('[data-form="'+formName+'"] [name="'+fieldName+'"]');
  await field.fill('正在编辑，保留这段输入');
  await tab.evaluate(() => {
    window.workspaceMessages = [];
    const channel = new BroadcastChannel('fai.workspace.updates');
    channel.onmessage = ({data}) => window.workspaceMessages.push(data);
  });
  return {tab,field};
}

async function checkUpdate({tab,field}, workspaceId, kind, requestPath) {
  const notice = tab.locator('.workspace-refresh-notice');
  await notice.waitFor();
  assert.equal(await field.inputValue(),'正在编辑，保留这段输入');
  await tab.waitForFunction(() => window.workspaceMessages.length > 0);
  assert.deepEqual(await tab.evaluate(() => window.workspaceMessages),[{workspaceId,kind}]);
  const [request] = await Promise.all([
    tab.waitForRequest(request => request.method()==='GET' && new URL(request.url()).pathname===requestPath),
    notice.click(),
  ]);
  assert.equal(request.headers()['x-workspace-id'],workspaceId);
}

async function createMember(t, { app, api, browser, origin, workspace }) {
  const email = randomUUID() + '@example.test';
  const signup = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, {
    email, type: 'personal', displayName: '内容验收成员', password: 'merchant-content-fixture',
  }) });
  assert.equal(signup.statusCode, 201, signup.body);
  const { token } = signup.json();
  const invite = await api('POST', '/v1/invitations', { email, role: 'member' });
  const authorization = 'Bearer ' + token;
  const joined = await app.inject({ method: 'POST', url: '/v1/invitations/accept',
    headers: { authorization }, payload: { token: invite.token } });
  assert.equal(joined.statusCode, 200, joined.body);
  const request = (method, url, payload) => app.inject({ method, url, payload,
    headers: { authorization, 'x-workspace-id': workspace } });
  const open = async route => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    t.after(() => context.close().catch(() => {}));
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await seedStudioSession(context, origin, token, workspace);
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    page.on('pageerror', error => t.diagnostic('Member workbench error: ' + error.message));
    await page.goto(origin + '/#' + route, { waitUntil: 'commit' });
    return page;
  };
  return { request, open };
}

test('merchant platform rules apply to a member’s workbench review', options, async t => {
  const fixture = await createStudioFixture(t);
  const { page, open, act } = fixture;
  page.setDefaultTimeout(60000);
  await page.setViewportSize({ width: 1024, height: 768 });
  const member = await createMember(t, fixture);
  const rules = page.locator('[data-form=copy-rules]');
  await open('/merchant#copy-review');
  await rules.waitFor({ state: 'attached' }).catch(async error => {
    t.diagnostic('Merchant page: ' + await page.locator('#merchantContent').innerText());
    throw error;
  });
  await page.getByRole('link', { name: '淘宝', exact: true }).click();
  await page.waitForURL('**/merchant#copy-review/taobao');
  await page.locator('[aria-current=page]').filter({ hasText: /^淘宝$/ }).waitFor();
  await rules.locator('[name=titleLimit]').fill('30');
  await rules.locator('[name=sellingPointLimit]').fill('50');
  await rules.locator('[name=forbiddenPhrases]').fill('跨端规则验收词');
  await act('后台保存平台规则', rules.getByRole('button', { name: '保存规则' }),
    { method: 'PUT', path: '/v1/copywriting/rules/taobao' });
  await page.locator('[data-form=copy-review]').waitFor();

  await page.close();
  const workbench = await member.open('copy-review/taobao');
  const review = workbench.locator('[data-form=copy-review]');
  await review.locator('[name=title]').fill('商品含跨端规则验收词');
  await review.getByRole('button', { name: '校验文案' }).click();
  await workbench.getByText('命中禁用短语 跨端规则验收词', { exact: true }).waitFor();
  assert.equal(await workbench.locator('[data-form=copy-rules]').count(), 0);
});

test('merchant forwards a rights notice to the affected member’s workbench inbox', options, async t => {
  const fixture = await createStudioFixture(t);
  const { page, api, open, act } = fixture;
  page.setDefaultTimeout(60000);
  await page.setViewportSize({ width: 390, height: 844 });
  const member = await createMember(t, fixture);
  const assetResponse = await member.request('POST', '/v1/assets', {
    name: 'rights-fixture.png', mediaType: 'image/png', source: '验收素材', purpose: '案件验收',
    dataBase64: createCanvas(8, 8).toBuffer('image/png').toString('base64'),
  });
  assert.equal(assetResponse.statusCode, 201, assetResponse.body);
  const assetId = assetResponse.json().id;
  const root = '/v1/rights/notices';
  const entry = await api('POST', root, { id: randomUUID(), assetId, statement: '请核对素材使用授权。', evidenceReference: '证据编号 R-17' });
  const target = root + '/' + entry.id;
  assert.equal((await member.request('GET', target)).statusCode, 404);
  assert.equal((await member.request('GET', '/v1/notifications')).json().items.some(message => message.data.noticeId === entry.id), false);

  const caseLink = page.locator('a[href="#rights/' + entry.id + '"]');
  await open('/merchant#rights');
  await caseLink.waitFor({ state: 'attached' }).catch(async error => {
    t.diagnostic('Merchant page: ' + await page.locator('#merchantContent').innerText());
    throw error;
  });
  await act('后台查看权利通知', caseLink, { method: 'GET', path: target });
  await page.waitForURL('**/merchant#rights/' + entry.id);
  const action = page.locator('[data-form=rights-action]');
  const editing = await editingTab(page,'rights/'+entry.id,'rights-action','explanation');
  await action.locator('[name=action]').selectOption('forward');
  await action.locator('[name=explanation]').fill('请在工作台核对授权材料。');
  await act('后台转送权利通知', action.getByRole('button', { name: '提交处理' }), { method: 'POST', path: target + '/actions' });
  await page.getByText('已转送', { exact: true }).waitFor();
  await checkUpdate(editing,fixture.workspace,'rights',target);
  await editing.tab.getByText('已转送', { exact: true }).waitFor();
  await editing.tab.close();

  await page.close();
  const workbench = await member.open('inbox');
  const notice = workbench.locator('.live-item').filter({ hasText: '转送通知' });
  await notice.getByRole('link', { name: '查看案件' }).click();
  await workbench.getByText('已转送', { exact: true }).waitFor();
  await workbench.getByText('请在工作台核对授权材料。', { exact: true }).waitFor();
  assert.equal(await workbench.locator('[data-form=rights-action]').count(), 0);
});

test('merchant Feishu replies expose pending, sent, failed and uncertain delivery', options, async t => {
  const feishu = new Map();
  const fixture = await createStudioFixture(t, { feishu });
  const { app, db, page, open, act, api, workspace } = fixture;
  page.setDefaultTimeout(60000);
  const root = '/v1/channels/feishu';
  const thread = root + '/fixture/inbox/stock-question';
  feishu.set('fixture', { id: 'fixture', workspaceId: workspace, fingerprint: createHash('sha256').update('channel').digest('hex'),
    verify: () => ({ eventId: 'stock-question', remoteMessageId: 'test-message', content: '请问库存还有吗？', chatId: 'test-chat' }),
    send: async (chat, content) => {
      assert.equal(chat, 'test-chat');
      if (content === '失败记录') throw new ProviderError('FIXTURE_REJECTED');
      if (content === '待核实记录') throw new ProviderError('FIXTURE_TIMEOUT', true);
      assert.equal(content, '库存已核对');
      return 'fixture-delivery-id';
    },
  });
  const inbound = await app.inject({ method: 'POST', url: root + '/fixture/events', headers: { 'content-type': 'application/json' }, payload: '{}' });
  assert.equal(inbound.statusCode, 200, inbound.body);
  const member = await createMember(t, fixture);
  assert.equal((await member.request('GET', thread)).statusCode, 403);
  const link = page.getByRole('link', { name: '查看与回复' });
  await open('/merchant#feishu', link);
  await act('后台查看飞书消息', link, { method: 'GET', path: thread });
  await page.waitForURL('**/merchant#feishu/fixture/stock-question');
  const reply = page.locator('[data-form=feishu-send]');
  const editing = await editingTab(page,'feishu/fixture/stock-question','feishu-send','content');
  await reply.locator('textarea').fill('库存已核对');
  await act('后台提交飞书回复', reply.getByRole('button', { name: '确认发送回复' }), { method: 'PUT', path: /\/replies\/[\da-f-]+$/ });
  const refresh = page.getByRole('button', { name: '刷新投递状态' });
  const status = (content, label) => page.locator('.live-item').filter({ hasText: content }).getByText(label);
  await status('库存已核对', /^待发送 ·/).waitFor();
  await checkUpdate(editing,workspace,'feishu',thread);
  await editing.tab.locator('.live-item').filter({hasText:'库存已核对'}).getByText(/^待发送 ·/).waitFor();
  await editing.tab.close();
  assert.equal(await dispatchFeishuReply({ db, feishu }), true);

  for (const [content, attempts] of [['失败记录', 1], ['待核实记录', 3]]) {
    const id = randomUUID();
    await api('PUT', thread + '/replies/' + id, { content, confirmed: true });
    for (let n = 0; n < attempts; n++) {
      await db.query('UPDATE feishu_replies SET available_at=now() WHERE id=$1', [id]);
      assert.equal(await dispatchFeishuReply({ db, feishu }), true);
    }
  }
  await act('后台刷新投递状态', refresh, { method: 'GET', path: thread });
  await status('库存已核对', /^已发送 ·/).waitFor();
  await status('失败记录', /^发送失败 · FIXTURE_REJECTED/).waitFor();
  await status('待核实记录', /^待核实是否送达 · FIXTURE_TIMEOUT/).waitFor();
  await page.getByRole('link', { name: '返回飞书消息' }).click();
  await link.waitFor();
  await page.getByRole('link', { name: '返回客服工作台' }).click();
  await page.waitForURL('**/merchant#customer');
});
