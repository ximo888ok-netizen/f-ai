import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { setStudioCookie } from '../test-support/studio-browser-session.js';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { installModels } from '../src/models.js';

import { browserTest, confirm, dialogOf, panelOf, openTab } from '../test-support/admin-console-controls.js';

test('workspace administration updates the actual wallet, permissions, models and audit trail', browserTest, async t => {
  const checks = [];
  const upstream = createServer((request, reply) => {
    checks.push(request.method + ' ' + request.url);
    reply.setHeader('content-type', 'application/json');
    reply.end(JSON.stringify({ data: [{ id: 'fixture-chat' }] }));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const { app, page, origin, open, api, read, act, workspace, session, headers } = await createStudioFixture(t, {
    configureProviders: providers => installModels(providers, [{
      id: 'native-admin-fixture', model: 'fixture-chat', protocol: 'chat-completions',
      baseUrl: 'http://127.0.0.1:' + upstream.address().port + '/v1/', checkModels: true
    }])
  });
  const shell = panelOf(page), dialog = dialogOf(page);
  const memberEmail = 'admin-fixture@example.test';
  await page.goto(origin + '/#settings', {waitUntil:'domcontentloaded'});
  await page.locator('[data-form=settings]').waitFor({timeout:30000});
  assert.equal(await page.locator('a[href^="#admin"], #main a[href^="/merchant"]').count(), 0);
  await page.locator('#profile').click();
  assert.equal(await page.locator('#account-menu a[href^="#admin"]').count(), 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', {name:'查找功能'});
  await search.getByRole('searchbox').fill('管理员控制台');
  await search.getByText('没有匹配功能。', {exact:true}).waitFor();
  await search.getByRole('button', {name:'关闭',exact:true}).click();
  await search.waitFor({state:'hidden'});
  const key = 'fai.admin.v1:' + session.account.id + ':' + workspace;
  await page.evaluate(key => {
    localStorage.setItem(key + ':connection', JSON.stringify({mode:'demo'}));
    localStorage.setItem(key + ':data', JSON.stringify({users:[], plans:[], models:[]}));
  }, key);
  await open('admin', '.adm-kpi-grid');
  await shell.getByText('当前工作台服务', { exact: true }).waitFor();
  assert.equal(await shell.locator('.adm-kpi-val').nth(2).innerText(), '500');
  await openTab(page, 'users');
  await shell.getByRole('button', { name: '邀请成员', exact: true }).click();
  await dialog.getByLabel('邮箱').fill(memberEmail);
  await act('创建工作区一次性邀请', dialog.getByRole('button', { name: '确认', exact: true }),
    { method: 'POST', path: '/v1/invitations', status: 201 });
  await shell.locator('[data-invite-link]').waitFor();
  const invite = new URL(await shell.locator('[data-invite-link]').inputValue()).hash.split('/')[1];
  const registration = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, {
    type: 'personal', email: memberEmail, password: 'synthetic-member-password', displayName: '实际受邀成员'
  }) });
  assert.equal(registration.statusCode, 201);
  const member = registration.json();
  const memberHeaders = { authorization: 'Bearer ' + member.token, 'x-workspace-id': workspace };
  const accepted = await app.inject({
    method: 'POST', url: '/v1/invitations/accept', headers: memberHeaders, payload: { token: invite }
  });
  assert.equal(accepted.statusCode, 200);
  assert.equal((await app.inject({ url: '/v1/admin/workspace/overview', headers: memberHeaders })).statusCode, 403);
  const otherWorkspace = member.workspaces[0].id;
  assert.equal((await app.inject({
    url: '/v1/admin/workspace/members', headers: { ...headers, 'x-workspace-id': otherWorkspace }
  })).statusCode, 404);
  await open('admin/users', '.admin-shell');
  const memberRow = shell.getByRole('row').filter({ hasText: memberEmail });
  await memberRow.getByRole('button', { name: '调积分' }).click();
  await dialog.getByLabel('积分数').fill('60');
  await dialog.getByLabel('调账原因').fill('分配任务预算');
  const transferPath = '/v1/admin/workspace/credits/adjust';
  await act('从实际工作区钱包分配积分', dialog.getByRole('button', { name: '确认', exact: true }),
    { method: 'POST', path: transferPath });
  await memberRow.getByText('60', { exact: true }).waitFor();
  assert.equal((await read('/v1/credits/wallet')).available, 440);
  assert.equal(await page.locator('#topCreditText').innerText(), '440');

  const reclaim = { userId: member.account.id, delta: -10, reason: '回收闲置积分', operationId: crypto.randomUUID() };
  const replies = await Promise.all([api('POST', transferPath, reclaim), api('POST', transferPath, reclaim)]);
  assert.deepEqual(replies.map(reply => reply.replayed).sort(), [false, true]);
  const conflict = await app.inject({ method: 'POST', url: transferPath, headers, payload: { ...reclaim, delta: 10 } });
  assert.equal(conflict.statusCode, 409);
  const excess = await app.inject({ method: 'POST', url: transferPath, headers,
    payload: { ...reclaim, operationId: crypto.randomUUID(), delta: -51 } });
  assert.equal(excess.statusCode, 409);
  assert.equal((await read('/v1/credits/wallet')).available, 450);
  const nativeWallet = await app.inject({ url: '/v1/credits/wallet', headers: memberHeaders });
  assert.equal(nativeWallet.json().available, 50);

  await openTab(page, 'subscriptions');
  await shell.getByRole('row').filter({ hasText: '实际受邀成员' }).getByRole('button', { name: '编辑额度' }).click();
  await dialog.getByLabel('累计任务积分上限（留空为不限）').fill('20');
  await confirm(dialog);
  await dialog.waitFor({ state: 'detached' });
  const limit = await app.inject({ url: '/v1/credits/limit', headers: memberHeaders });
  assert.equal(limit.json().limit, 20);
  await openTab(page, 'models');
  const model = shell.getByRole('row').filter({ hasText: 'fixture-chat' });
  await model.getByRole('button', { name: '测试连通性' }).click();
  await model.getByText('连通', { exact: true }).waitFor();
  assert.deepEqual(checks, ['GET /v1/models']);
  await model.getByRole('switch').click();
  await model.locator('[aria-checked=false]').waitFor();
  assert.equal((await read('/v1/models')).items.some(item => item.id === 'native-admin-fixture'), false);
  await model.getByRole('switch').click();
  await model.locator('[aria-checked=true]').waitFor();
  assert.equal((await read('/v1/models')).items.some(item => item.id === 'native-admin-fixture'), true);

  await openTab(page, 'server');
  await shell.getByRole('button', { name: '检查服务和数据库' }).click();
  await shell.getByRole('status').filter({ hasText: '服务和共享数据库均已就绪' }).waitFor();
  await openTab(page, 'credits');
  assert.equal(await shell.getByRole('cell', { name: '调入', exact: true }).count(), 2);
  await openTab(page, 'overview');
  assert.equal(await shell.locator('.adm-kpi-val').nth(2).innerText(), '500');
  const history = (await read('/v1/merchant/audit-events')).items.filter(event => event.action === 'credits.reallocated');
  assert.deepEqual(history.map(event => event.detail.delta), [-10, 60]);
  assert.ok(history.every(event => event.actorId === session.account.id));
  await Promise.all(['预算一', '预算二'].map(reason => api('POST', transferPath, {
    userId: member.account.id, delta: 5, reason, operationId: crypto.randomUUID()
  })));
  assert.equal((await read('/v1/credits/wallet')).available, 440);
  assert.equal((await app.inject({url:'/v1/credits/wallet', headers:memberHeaders})).json().available, 60);
});

test('workbench glass follows all three materials and the sidebar fits narrow screens', browserTest, async (t) => {
  const { page, open } = await createStudioFixture(t);
  await open('chat/new', '.agent-composer > .glow-body');
  const body = page.locator('.agent-composer > .glow-body');
  const rings = new Set();
  const track = page.locator('.head-themes .dm-track');
  const box = await track.boundingBox();
  for (const [fraction, material] of [
    [0.17, 'dark'],
    [0.5, 'gray'],
    [0.83, 'white']
  ]) {
    await track.click({ position: { x: Math.round(box.width * fraction), y: Math.round(box.height / 2) } });
    await page.waitForFunction((m) => document.documentElement.dataset.material === m, material);
    const style = await body.evaluate((el) => ({
      ring: getComputedStyle(el, '::before').backgroundImage,
      width: getComputedStyle(el, '::before').paddingTop,
      filter: getComputedStyle(el).backdropFilter,
      mask: getComputedStyle(el, '::before').maskComposite,
      font: getComputedStyle(document.body).fontFamily
    }));
    assert.match(style.filter, /blur\(28px\) saturate\(1.85\)/);
    assert.match(style.font, /Inter/);
    assert.equal(style.width, '1.5px');
    assert.ok(style.mask.split(',').every((mode) => mode.trim() === 'exclude'));
    rings.add(style.ring);
  }
  assert.equal(rings.size, 3);
  await page.mouse.move(0, 0);
  const shadow = await body.evaluate((el) => getComputedStyle(el).boxShadow);
  await body.hover();
  await page.waitForFunction(
    (before) => getComputedStyle(document.querySelector('.glow-body')).boxShadow !== before,
    shadow
  );
  assert.equal(await page.locator('.agent-composer .glow-rim').count(), 1);
  await page.evaluate(
    () => (document.querySelector('#profile .account-name').textContent = '跨境电商工作区'.repeat(14))
  );
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 850 });
    if (width === 390) await page.locator('#studioMenu').click();
    const bounds = await page.locator('.sidebar-footer').evaluate((footer) => {
      const [link, profile] = [footer.querySelector(':scope > a'), footer.querySelector('#profile')].map((el) =>
        el.getBoundingClientRect()
      );
      const box = footer.getBoundingClientRect();
      return {
        row: getComputedStyle(footer).flexDirection,
        inBounds: link.left >= box.left - 1 && profile.right <= box.right + 1 && link.right <= box.right + 1,
        stacked: link.bottom <= profile.top + 1,
        documentFits: document.documentElement.scrollWidth <= innerWidth
      };
    });
    assert.deepEqual(
      bounds,
      { row: 'column', inBounds: true, stacked: true, documentFits: true },
      'viewport ' + width
    );
  }
});

test(
  'blocked local storage and unprivileged accounts have separate administrative outcomes',
  browserTest,
  async (t) => {
    const { page, app, open, origin } = await createStudioFixture(t);
    await page.addInitScript(() =>
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('Disabled', 'SecurityError');
        }
      })
    );
    await open('admin/server', '.admin-shell');
    const shell = panelOf(page), dlg = dialogOf(page);
    await shell.getByRole('status').filter({ hasText: '浏览器存储不可用' }).waitFor();
    await shell.getByRole('button', {name:'编辑连接配置'}).click();
    assert.deepEqual(await dlg.getByLabel('运行模式').locator('option').evaluateAll(items => items.map(i => i.value)), ['workspace','remote']);
    await dlg.getByRole('button', {name:'取消'}).click();
    await openTab(page, 'users');
    await shell.getByRole('button', {name:'邀请成员'}).waitFor();
    // A real personal workspace owner is not a platform administrator.
    const identity = await app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: await registrationPayload(app, {
        type: 'personal',
        email: crypto.randomUUID() + '@example.test',
        password: 'personal-test-secret',
        displayName: '个人用户'
      })
    });
    assert.equal(identity.statusCode, 201, identity.body);
    const { token, workspaces } = identity.json();
    await setStudioCookie(page.context(), origin, token);
    await page.evaluate(workspace=>sessionStorage.setItem('fai.live.workspace',workspace),workspaces[0].id);
    await page.reload();
    await page.getByRole('alert').filter({ hasText: '仅供企业工作区' }).waitFor();
    await page.goto(origin + '/#settings');
    await page.locator('#main h1').filter({ hasText: '设置' }).waitFor();
    assert.equal(await page.locator('.admin-entry-card').count(), 0);
    assert.equal(await page.locator('[data-account-admin]').count(), 0);
  }
);
