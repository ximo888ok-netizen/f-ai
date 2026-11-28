import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { initialDemo, overview, applyDemo } from '../test-support/admin-console-state.js';
import { browserTest, confirm, dialogOf, panelOf, openTab } from '../test-support/admin-console-controls.js';

test(
  'six console modules submit and read back actions through the configured service',
  browserTest,
  async (t) => {
    const { page, open, read, origin, session } = await createStudioFixture(t);
    const state = initialDemo(session.account);
    await page.route(origin + '/test-admin/**', async route => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path.endsWith('/health')) return route.fulfill({json:{status:'ok'}});
      if (req.headers().authorization !== 'Bearer test-only-admin') return route.fulfill({status:403,json:{}});
      if (req.method() === 'GET') return route.fulfill({json:path.endsWith('/overview') ? overview(state) : state});
      const values = req.postDataJSON() ?? {};
      const id = path.split('/').pop();
      const action = req.method() === 'DELETE' ? (path.includes('/users/') ? 'user-delete' : 'model-delete') : values.action;
      try {
        applyDemo(state, session.account, action, {...values, id:values.id ?? (req.method() === 'DELETE' ? id : undefined)});
        return route.fulfill({json:{ok:true}});
      } catch {
        return route.fulfill({status:409,json:{}});
      }
    });
    await open('admin/server', '.admin-shell');
    await panelOf(page).getByRole('button',{name:'编辑连接配置'}).click();
    const config = dialogOf(page);
    await config.getByLabel('运行模式').selectOption('remote');
    await config.getByLabel('后台 Base URL').fill(origin + '/test-admin');
    await config.getByLabel('管理凭据', {exact:true}).fill('test-only-admin');
    await confirm(config);
    await config.waitFor({state:'detached'});
    await openTab(page, 'overview');
    const shell = panelOf(page),
      dlg = dialogOf(page);
    const click = (label, where = shell) => where.getByRole('button', { name: label, exact: true }).click();
    const submit = async () => {
      await confirm(dlg);
      await dlg.waitFor({ state: 'detached' });
    };
    await shell.getByRole('heading', { name: '管理审计日志' }).waitFor();
    assert.equal(await shell.locator('.adm-tabs a').count(), 6);
    assert.equal(await shell.locator('.adm-trend-svg').evaluate((el) => getComputedStyle(el).height), '160px');
    assert.equal(await shell.locator('h1').evaluate((el) => getComputedStyle(el).fontWeight), '500');
    assert.equal(
      await shell
        .locator('.adm-kpi-val')
        .first()
        .evaluate((el) => getComputedStyle(el).fontWeight),
      '400'
    );

    await openTab(page, 'users');
    await click('新增用户');
    await dlg.getByLabel('姓名').fill('审查用户');
    await dlg.getByLabel('邮箱').fill('demo@example.test');
    await submit();
    await shell.getByRole('searchbox').fill('DEM');
    const user = shell.getByRole('row').filter({ hasText: 'demo@example.test' });
    await click('编辑', user);
    await dlg.getByLabel('角色').selectOption('admin');
    await submit();
    await user.getByRole('switch').click();
    await user.locator('[role=switch][aria-checked=false]').waitFor();
    await shell.locator('[data-filter=status]').selectOption('disabled');
    await user.waitFor();
    assert.equal(await shell.locator('tbody tr').count(), 1);
    await user.getByRole('switch').click();
    await shell.locator('[data-filter=status]').selectOption('');
    await click('调积分', user);
    await dlg.getByLabel('积分数').fill('80');
    await dlg.getByLabel('实际入账金额（元）').fill('12.34');
    await dlg.getByLabel('调账原因').fill('本地验收');
    await submit();
    await click('调积分', user);
    await dlg.getByLabel('变动方向').selectOption('subtract');
    await dlg.getByLabel('积分数').fill('90');
    await dlg.getByLabel('调账原因').fill('余额不足用例');
    await confirm(dlg);
    await dlg.getByRole('alert').getByText(/HTTP 409/).waitFor();
    await dlg.getByLabel('积分数').fill('10');
    await submit();
    await openTab(page, 'credits');
    await shell.getByText('¥12.34', { exact: true }).waitFor();
    await click('新增档位');
    await dlg.getByLabel('档位名称').fill('验收档');
    await dlg.getByLabel('赠送积分').fill('8');
    await submit();
    const tier = shell.locator('.adm-subcard').filter({ hasText: '验收档' });
    await tier.getByRole('switch').click();
    await tier.locator('[role=switch][aria-checked=false]').waitFor();
    assert.equal(await tier.getByRole('switch').getAttribute('aria-checked'), 'false');
    await click('编辑倍率', shell.getByRole('row').filter({ hasText: '文本生成' }));
    await dlg.getByLabel('积分扣费倍率').fill('2');
    await submit();
    await openTab(page, 'subscriptions');
    const pro = shell.locator('.adm-subcard').filter({ hasText: '专业版' });
    await click('编辑套餐', pro);
    await dlg.getByLabel('月赠积分').fill('3');
    await submit();
    await click('手动开通');
    await dlg.getByLabel('用户').selectOption({ label: '审查用户 · demo@example.test' });
    await dlg.getByLabel('套餐').selectOption('pro');
    await submit();
    await click('续费 30 天');
    await submit();
    await click('取消订阅');
    await submit();
    await shell.getByText('已取消', { exact: true }).waitFor();
    await openTab(page, 'models');
    await click('新增模型');
    await dlg.getByLabel('Provider').fill('测试通道');
    await dlg.getByLabel('Model ID').fill('test-image');
    await dlg.getByLabel('类型').selectOption('image');
    await dlg.getByLabel('Base URL').fill('https://models.example.test');
    await dlg.getByLabel('API Key', { exact: true }).fill('synthetic-preview-key');
    await click('显示API Key', dlg);
    await submit();
    await click('测试连通性');
    await shell.getByRole('status').filter({ hasText: '模型连通性测试通过' }).waitFor();
    await openTab(page, 'server');
    await click('检查 /health');
    await shell.getByRole('status').filter({ hasText: '后台健康检查通过' }).waitFor();
    const download = page.waitForEvent('download');
    await click('导出配置 JSON');
    const obj = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    assert.equal(obj.mode, 'remote');
    assert.ok(!('secret' in obj));
    assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('synthetic-preview-key'));
    await open('admin/overview', '.adm-kpi-grid');
    await shell.getByText('¥12.34', { exact: true }).first().waitFor();
    await shell.locator('.adm-kpi-val').filter({ hasText: /^76$/ }).waitFor();
    await shell
      .locator('.adm-log-list')
      .getByText(/续期 30 天/)
      .waitFor();
    await shell
      .locator('.adm-log-list')
      .getByText(/演示连通性检查通过/)
      .waitFor();
    assert.equal((await read('/v1/credits/wallet')).available, 500, 'external service uses its own ledger');
    await openTab(page, 'users');
    await click('删除', user);
    await click('取消', dlg);
    assert.equal(await user.count(), 1);
    await click('删除', user);
    await submit();
    assert.equal(await user.count(), 0);
    await openTab(page, 'models');
    await click('移除');
    await submit();
    assert.equal(await shell.getByText('test-image', { exact: true }).count(), 0);
  }
);

test(
  'configured backend uses dedicated credentials, reports failures and never exports the secret',
  browserTest,
  async (t) => {
    const { page, open, origin } = await createStudioFixture(t);
    const seen = [];
    const sample = {
      id: 'customer-a',
      name: '接入账号',
      email: 'remote@example.test',
      role: 'member',
      enabled: true,
      balance: 10
    };
    await page.route(origin + '/admin-fixture/**', async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      seen.push({
        path: url.pathname,
        method: req.method(),
        headers: await req.allHeaders(),
        body: req.postDataJSON()
      });
      if (url.pathname.endsWith('/health')) return route.fulfill({ json: { status: 'ok' } });
      if (req.headers()['x-admin-secret'] !== 'test-only-admin-secret')
        return route.fulfill({ status: 403, json: {} });
      if (url.pathname.endsWith('/users') && req.method() === 'GET')
        return route.fulfill({ json: { users: [sample] } });
      if (url.pathname.endsWith('/users/customer-a')) return route.fulfill({ status: 403, json: {} });
      return route.fulfill({
        json: { totals: { users: 1, credits: 10, revenueCents: 0, models: 0 }, trend: [], audit: [] }
      });
    });
    await open('admin/server', '.admin-shell');
    const shell = panelOf(page),
      dlg = dialogOf(page);
    await shell.getByRole('button', { name: '编辑连接配置' }).click();
    await dlg.getByLabel('运行模式').selectOption('remote');
    await dlg.getByLabel('后台 Base URL').fill(origin + '/admin-fixture');
    await dlg.getByLabel('鉴权方式').selectOption('secret');
    await dlg.getByLabel('管理凭据', { exact: true }).fill('test-only-admin-secret');
    await confirm(dlg);
    await dlg.waitFor({ state: 'detached' });
    await shell.getByRole('button', { name: '检查 /health' }).click();
    await shell.getByRole('status').filter({ hasText: '后台健康检查通过' }).waitFor();
    await openTab(page, 'users');
    const row = shell.getByRole('row').filter({ hasText: sample.email });
    await row.getByRole('switch').click();
    await shell.getByRole('status').filter({ hasText: 'HTTP 403' }).waitFor();
    assert.equal(await row.getByRole('switch').getAttribute('aria-checked'), 'true');
    const patch = seen.find((x) => x.method === 'PATCH');
    assert.equal(patch.body.enabled, false);
    assert.equal(patch.headers['x-admin-secret'], 'test-only-admin-secret');
    assert.equal(patch.headers.authorization, undefined);
    assert.equal(patch.headers['x-workspace-id'], undefined);
    assert.equal(seen.find((x) => x.path.endsWith('/health')).headers['x-admin-secret'], undefined);
    await openTab(page, 'server');
    const downloaded = page.waitForEvent('download');
    await shell.getByRole('button', { name: '导出配置 JSON' }).click();
    assert.ok(!(await readFile(await (await downloaded).path(), 'utf8')).includes('test-only-admin-secret'));
    await page.reload();
    await shell.getByText('未设置', { exact: true }).first().waitFor();
    await openTab(page, 'users');
    await shell.getByRole('alert').filter({ hasText: '重新输入' }).waitFor();
  }
);
