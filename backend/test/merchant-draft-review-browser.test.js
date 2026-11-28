import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('a workbench member sends a saved revision, a merchant returns it, and the member reads the reason',
  { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 240000 }, async t => {
    const { app, api, browser, origin, workspace, page, open, act } = await createStudioFixture(t, { credits: 0 });
    page.setDefaultTimeout(60000);
    const email = randomUUID() + '@example.test';
    const signup = await app.inject({ method: 'POST', url: '/v1/auth/register',
      payload: await registrationPayload(app, { type: 'personal', displayName: '商品运营员', email, password: 'isolated-review-browser' }) });
    assert.equal(signup.statusCode, 201, signup.body);
    const member = signup.json();
    const invitation = await api('POST', '/v1/invitations', { email, role: 'member' });
    const headers = { authorization: 'Bearer ' + member.token, 'x-workspace-id': workspace };
    const join = await app.inject({ method: 'POST', url: '/v1/invitations/accept', headers, payload: { token: invitation.token } });
    assert.equal(join.statusCode, 200, join.body);
    const image = await app.inject({ method: 'POST', url: '/v1/assets', headers, payload: { name: 'cover.png', mediaType: 'image/png',
      source: '验收样图', purpose: '草稿图片',
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jYl8AAAAASUVORK5CYII=' } });
    assert.equal(image.statusCode, 201, image.body);
    const draftId = randomUUID();
    const draftPath = '/v1/studio/pinduoduo-drafts/' + draftId;
    const draft = await app.inject({ method: 'PUT', url: draftPath, headers, payload: { revision: 0, title: '棉质短外套',
      description: '本版本使用棉质面料', specification: '米色', sku: 'COAT-01', priceMinor: 15900, stock: 0,
      images: [{ role: 'main', assetId: image.json().id }] } });
    assert.equal(draft.statusCode, 200, draft.body);

    const pageDiagnostics = [];
    page.on('console', message => { if (message.type() === 'error') pageDiagnostics.push(message.text()); });
    page.on('requestfailed', request => pageDiagnostics.push(request.url() + ' ' + request.failure()?.errorText));
    await open('/merchant#draft-reviews');
    try {
      await page.getByRole('heading', { name: '商品草稿审核', exact: true }).waitFor();
    } catch (error) {
      t.diagnostic(await page.locator('#merchantContent').innerText());
      for (const detail of pageDiagnostics) t.diagnostic(detail);
      throw error;
    }
    await page.getByText('当前没有待审核的商品草稿。').waitFor();
    const memberContext = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
    t.after(() => memberContext.close().catch(() => {}));
    await memberContext.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await memberContext.addInitScript(({ origin, token, workspace }) => {
      if (location.origin !== origin) return;
      sessionStorage.setItem('fai.live.session', token);
      sessionStorage.setItem('fai.live.workspace', workspace);
    }, { origin, token: member.token, workspace });
    const workbench = await memberContext.newPage();
    workbench.setDefaultTimeout(60000);
    const errors = [];
    workbench.on('pageerror', error => errors.push(error.message));
    await workbench.goto(origin + '/#drafts/' + draftId, { waitUntil: 'commit' });
    const reviewPanel = workbench.locator('[data-draft-review-panel]');
    const titleControl = workbench.locator('[data-form="save-draft"] [name="title"]');
    try {
      await titleControl.fill('未保存的工作稿标题');
    } catch (error) {
      t.diagnostic(await workbench.locator('#main').innerText());
      for (const detail of errors) t.diagnostic(detail);
      throw error;
    }
    await reviewPanel.getByRole('button', { name: '送审已保存版本 1' }).click();
    const [submission] = await Promise.all([
      workbench.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === draftPath + '/reviews'),
      workbench.getByRole('dialog').getByRole('button', { name: '确认送审' }).click(),
    ]);
    assert.equal(submission.status(), 200);
    const review = await submission.json();
    assert.equal(review.snapshot.title, '棉质短外套');
    await reviewPanel.getByText('待审核', { exact: false }).waitFor();
    assert.equal(await titleControl.inputValue(), '未保存的工作稿标题');

    await page.setViewportSize({ width: 390, height: 844 });
    const deskPath = '/v1/merchant/draft-reviews';
    await act('刷新草稿审核', page.getByRole('button', { name: '刷新', exact: true }), { method: 'GET', path: deskPath });
    const pending = page.locator('article.live-item').filter({ hasText: '棉质短外套' });
    assert.match(await pending.innerText(), /商品运营员/);
    await pending.getByText('查看送审商品资料').click();
    await pending.getByText('本版本使用棉质面料').waitFor();
    await pending.getByLabel('审核结论').selectOption('returned');
    await pending.getByLabel('审核理由（退回时必填）').fill('请补充规格尺寸');
    await act('退回版本', pending.getByRole('button', { name: '保存审核结论' }), { method: 'PATCH', path: deskPath + '/' + review.id });
    await page.getByText('当前没有待审核的商品草稿。').waitFor();
    await page.getByLabel('审核状态').selectOption('returned');
    await page.getByText('请补充规格尺寸').waitFor();

    await reviewPanel.getByRole('button', { name: '刷新审核记录' }).click();
    await reviewPanel.getByText('请补充规格尺寸').waitFor();
    assert.equal(await titleControl.inputValue(), '未保存的工作稿标题');
    assert.deepEqual(errors, []);
  });
