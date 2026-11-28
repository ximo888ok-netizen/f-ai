import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('a member submits in the workbench and the owner filters the settled record in the merchant console',
  { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 240000 }, async t => {
    const { app, api, browser, origin, workspace, page, open, act } = await createStudioFixture(t);
    const email = randomUUID() + '@example.test';
    const signup = await app.inject({ method: 'POST', url: '/v1/auth/register',
      payload: await registrationPayload(app, { type: 'personal', displayName: '文案编辑', email, password: 'isolated-activity-test' }) });
    assert.equal(signup.statusCode, 201, signup.body);
    const member = signup.json();
    const invite = await api('POST', '/v1/invitations', { email, role: 'member' });
    const join = await app.inject({ method: 'POST', url: '/v1/invitations/accept',
      headers: { authorization: 'Bearer ' + member.token }, payload: { token: invite.token } });
    assert.equal(join.statusCode, 200, join.body);
    await api('POST', '/v1/credits/allocate', { memberId: member.account.id, amount: 5, reference: randomUUID() });

    const memberContext = await browser.newContext({ reducedMotion: 'reduce' });
    t.after(() => memberContext.close().catch(() => {}));
    await memberContext.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await memberContext.addInitScript(({ origin, token, workspace }) => {
      if (location.origin !== origin) return;
      sessionStorage.setItem('fai.live.session', token);
      sessionStorage.setItem('fai.live.workspace', workspace);
    }, { origin, token: member.token, workspace });
    const customer = await memberContext.newPage();
    customer.setDefaultTimeout(60000);
    customer.on('pageerror', error => t.diagnostic('Workbench error: ' + error.message));
    page.on('pageerror', error => t.diagnostic('Merchant error: ' + error.message));
    await customer.goto(origin + '/#create/copywriting/copywriting.detect-terms', { waitUntil: 'commit' });
    const form = customer.locator('[data-form="task"]');
    await form.locator('[name="params.content"]').fill('仅供成员看到的待检测文案');
    const [post] = await Promise.all([customer.waitForResponse(r => r.request().method() === 'POST' &&
      new URL(r.url()).pathname === '/v1/tasks'), form.getByRole('button', { name: '提交任务', exact: true }).click()]);
    assert.equal(post.status(), 202);
    const task = await post.json();
    await customer.locator('#execution-state').getByText('成功', { exact: true }).waitFor();
    await memberContext.close();

    await open('/merchant#activity');
    assert.equal(await page.locator('#merchantContent h1').textContent(), '任务与模型用量', await page.locator('#merchantContent').innerText());
    const table = page.getByRole('table');
    await table.getByText('文案编辑', { exact: true }).waitFor();
    assert.match(await table.innerText(), /词语检测/);
    assert.match(await table.innerText(), new RegExp('已扣 ' + task.cost));
    await table.getByText('记录编号').click();
    assert.equal(await table.locator('code').innerText(), task.id);
    assert.doesNotMatch(await page.locator('#merchantContent').innerText(), /仅供成员看到/);
    const filter = page.locator('[data-form="activity-filter"]');
    await filter.locator('select[name="state"]').selectOption('failed');
    const endpoint = { method: 'GET', path: '/v1/merchant/activity' };
    await act('筛选失败任务', filter.getByRole('button', { name: '筛选', exact: true }), endpoint);
    await page.getByText('当前条件下没有任务或实时语音记录。').waitFor();
    await act('清除用量筛选', page.getByRole('button', { name: '清除筛选' }), endpoint);
    await table.getByText('文案编辑', { exact: true }).waitFor();
  });
