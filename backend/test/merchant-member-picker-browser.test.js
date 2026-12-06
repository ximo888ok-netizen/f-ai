import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { openSettings } from '../test-support/studio-menu.js';

const options = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 180000 };
const trialUrl = '/v1/merchant/features/copywriting';
const trialPolicy = ids => ({ version: 'builtin', mode: 'trial', enabled: true, revision: 0, memberIds: ids });

async function roster({ db, workspace }, count) {
  const prefix = randomUUID();
  const accounts = await db.query(`INSERT INTO accounts(id,email,password_hash,display_name,account_type)
    SELECT gen_random_uuid(),$1 || i || '@example.test','unused','组员 ' || lpad(i::text,4,'0'),'personal'
    FROM generate_series(1,$2::integer) AS i RETURNING id,display_name`, [prefix, count]);
  const ids = accounts.rows.sort((a,b) => a.display_name.localeCompare(b.display_name)).map(member => member.id);
  await db.query(`INSERT INTO memberships(workspace_id,account_id,role,created_at)
    SELECT $1,id,'member',now()+i*interval '1 second' FROM unnest($2::uuid[]) WITH ORDINALITY AS member(id,i)`,
  [workspace, ids]);
  return ids;
}

async function openTrial(fixture) {
  const { page, open } = fixture;
  const form = page.locator('[data-form=feature-copywriting]');
  const summary = form.locator('..').locator(':scope > summary');
  await open('/merchant#features', summary);
  await summary.click();
  await form.getByLabel('开放范围').selectOption('trial');
  return { form, summary, picker: form.locator('[data-member-picker]') };
}

test('a 1000-member feature trial retains choices across searches, pages and failed saves', options, async t => {
  const fixture = await createStudioFixture(t);
  const { page, api } = fixture;
  const ids = await roster(fixture, 1000);
  const memberRequests = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/v1/members') memberRequests.push(req.url());
  });
  await fixture.open('/merchant#features', page.locator('.merchant-feature-row').first());
  assert.equal(memberRequests.length, 0, 'closed feature editors must not fetch the roster');
  const { form, picker } = await openTrial(fixture);
  const candidates = picker.locator('[data-candidates]');
  const selected = picker.locator('[data-selected]');
  const choose = id => candidates.locator(`[value="${id}"]`).check();
  await choose(ids[0]);
  assert.equal(await page.locator('[data-candidates] input').count(), 50);
  await picker.getByRole('searchbox').fill('组员 09');
  await choose(ids[899]);
  await picker.getByRole('button', { name: '下一页' }).click();
  await choose(ids[949]);
  assert.equal(await selected.getByRole('button').count(), 3);
  const pendingSave = Promise.withResolvers();
  await page.route('**' + trialUrl, async route => {
    await pendingSave.promise;
    await route.fulfill({ status: 503, json: { error: { code: 'TEMPORARY_FAILURE', message: '本次保存失败，请重试。' } } });
  }, { times: 1 });
  const save = form.getByRole('button', { name: '保存功能设置' });
  await Promise.all([page.waitForRequest(request => new URL(request.url()).pathname === trialUrl), save.click()]);
  try {
    for (const control of [form.locator('[name=mode]'), candidates.locator('input').first(),
      page.locator('[data-form=feature-models]').locator('..').locator(':scope > summary')]) {
      await assert.rejects(control.click({ timeout: 500 }), /Timeout/);
    }
    assert.equal(await form.isVisible(), true);
  } finally { pendingSave.resolve(); }
  await form.locator('[data-merchant-form-error]').waitFor();
  assert.equal(await selected.getByRole('button').count(), 3);
  assert.equal(await form.getByLabel('开放范围').inputValue(), 'trial');
  const policy = async () => (await api('GET', '/v1/merchant/features')).items.find(item => item.id === 'copywriting');
  assert.deepEqual((await policy()).memberIds, []);
  await fixture.act('保存跨页试用名单', save, { method: 'PUT', path: trialUrl });
  assert.deepEqual((await policy()).memberIds.sort(), [ids[0],ids[899],ids[949]].sort());
  assert.ok(memberRequests.every(url => Number(new URL(url).searchParams.get('limit')) <= 51));
});

test('the trial limit, suspended members and unavailable saved IDs are explicit and preserve the policy', options, async t => {
  const fixture = await createStudioFixture(t);
  const { page, api, app, headers } = fixture;
  const ids = await roster(fixture, 101);
  const initial = ids.slice(1);
  await api('PUT', trialUrl, trialPolicy(initial));
  const policy = async () => (await api('GET', '/v1/merchant/features')).items.find(item => item.id === 'copywriting');
  for (const invalid of [[],ids]) {
    const result = await app.inject({ method: 'PUT', url: trialUrl, headers, payload: {
      ...trialPolicy(invalid), revision: (await policy()).revision } });
    assert.equal(result.statusCode, 400);
  }
  await api('PATCH', '/v1/members/' + ids[100] + '/state', { state: 'suspended' });
  const before = (await policy()).revision;
  const suspended = await app.inject({ method: 'PUT', url: trialUrl, headers, payload: {
    ...trialPolicy(initial), revision: before } });
  assert.equal(suspended.statusCode,400);
  assert.equal((await policy()).revision,before);
  const { picker, form } = await openTrial(fixture);
  const selected = picker.locator('[data-selected]');
  await selected.getByText(/组员 0101.*已停用/).waitFor();
  assert.equal(await selected.getByRole('button').count(), 100);
  const candidate = picker.getByRole('checkbox', { name: /组员 0001/ });
  await candidate.click();
  assert.equal(await candidate.isChecked(), false);
  await picker.getByRole('status').filter({ hasText: /最多.*100/ }).waitFor();
  await form.getByRole('button', { name: '保存功能设置' }).click();
  await form.getByRole('alert').filter({ hasText: /停用|不可用/ }).waitFor();
  assert.deepEqual((await policy()).memberIds.sort(), [...initial].sort());
  await selected.getByRole('button', { name: /移除.*组员 0101/ }).click();
  await candidate.check();
  await fixture.act('替换已停用试用成员', form.getByRole('button', { name: '保存功能设置' }),
    { method: 'PUT', path: trialUrl });
  assert.deepEqual((await policy()).memberIds.sort(), ids.slice(0,100).sort());

  // Simulate a formerly visible ID which the authorized member lookup can no longer return.
  await page.route('**/v1/members?**', async route => {
    if (!new URL(route.request().url()).searchParams.has('ids')) return route.continue();
    const response = await route.fetch();
    const { items } = await response.json();
    await route.fulfill({ response, json: { items: items.filter(item => item.id !== ids[99]) } });
  });
  const refreshed = await openTrial(fixture);
  await refreshed.picker.locator('[data-selected]').getByText(new RegExp(ids[99] + '.*需刷新')).waitFor();
  await refreshed.form.getByRole('button', { name: '保存功能设置' }).click();
  await refreshed.form.getByRole('alert').waitFor();
  assert.deepEqual((await policy()).memberIds.sort(), ids.slice(0,100).sort());
});

test('the project grant list and candidate search page independently and reject stale eligibility', options, async t => {
  const fixture = await createStudioFixture(t);
  const { page, db, api, app, headers, workspace } = fixture;
  const ids = await roster(fixture, 1000);
  const project = await api('POST', '/v1/projects', { name: '跨页授权项目' });
  const path = '/v1/projects/' + project.id + '/members';
  await db.query('INSERT INTO project_members(workspace_id,project_id,account_id) SELECT $1,$2,unnest($3::uuid[])',
    [workspace,project.id,ids.slice(0,80)]);
  await fixture.open('/merchant#projects/' + project.id, '[data-form=grant]');
  const grants = page.locator('[data-project-grants]');
  const picker = page.locator('[data-form=grant] [data-member-picker]');
  assert.equal(await grants.locator('[data-revoke-access]').count(), 25);
  await picker.getByRole('searchbox').fill('0080');
  await picker.getByText(/组员 0080.*已授权/).waitFor();
  await picker.getByRole('searchbox').fill('0999');
  await picker.getByRole('checkbox', { name: /组员 0999/ }).check();
  await grants.getByRole('button', { name: '下一页' }).click();
  await grants.getByText('组员 0026', { exact: true }).waitFor();
  assert.equal(await picker.locator('[data-selected]').getByRole('button').count(), 1);
  await api('PATCH', '/v1/members/' + ids[998] + '/state', { state: 'suspended' });
  await fixture.act('拦截已停用项目成员', page.getByRole('button', { name: '授权', exact: true }),
    { method: 'PUT', path: path + '/' + ids[998], status: 404 });
  await page.locator('[data-form=grant] [data-merchant-form-error]').waitFor();
  const grantById = id => api('GET', path + '?ids=' + id);
  assert.deepEqual((await grantById(ids[998])).items, []);
  await picker.locator('[data-selected]').getByRole('button').click();
  await picker.getByRole('searchbox').fill('1000');
  await picker.getByRole('checkbox', { name: /组员 1000/ }).check();
  await fixture.act('授予项目访问', page.getByRole('button', { name: '授权', exact: true }),
    { method: 'PUT', path: path + '/' + ids[999] });
  assert.equal((await grantById(ids[999])).items[0].id, ids[999]);
  await api('PATCH', '/v1/members/' + ids[80], { role: 'admin' });
  const promoted = await app.inject({ method:'PUT', url: path + '/' + ids[80], headers });
  assert.equal(promoted.statusCode,404);
  assert.deepEqual((await grantById(ids[80])).items,[]);
  await api('PATCH', '/v1/projects/' + project.id, { state: 'archived' });
  const archived = await app.inject({ method:'PUT', url: path + '/' + ids[81], headers });
  assert.equal(archived.statusCode,409);
});

test('member lookup reports authorization and service errors and ignores late responses after search, close or workspace change', options, async t => {
  const fixture = await createStudioFixture(t);
  const { page, db, session, headers, app } = fixture;
  const originalIds = await roster(fixture, 10);
  const other = randomUUID();
  await db.query("INSERT INTO workspaces(id,kind,name) VALUES ($1,'enterprise','另一家企业')", [other]);
  await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES ($1,$2,'owner')", [other,session.account.id]);
  const lookup = await app.inject({ method:'GET', url:'/v1/members?ids=' + originalIds[0],
    headers:{...headers, 'x-workspace-id':other} });
  assert.equal(lookup.statusCode,200,lookup.body);
  assert.deepEqual(lookup.json().items,[]);
  // Delay delivery after the real response and ignore abort, as a transport with a queued response can do.
  await page.addInitScript(() => {
    const fetchRequest = window.fetch.bind(window);
    window.pendingMemberQueries = {};
    window.fetch = async (url, init) => {
      const parsed = new URL(url, location.href);
      const q = parsed.searchParams.get('q');
      if (parsed.pathname !== '/v1/members' || !['0001','0002','0003'].includes(q)) return fetchRequest(url, init);
      const response = await fetchRequest(url, { ...init, signal: undefined });
      await new Promise(resolve => { window.pendingMemberQueries[q] = resolve; });
      return response;
    };
  });
  const { picker, form, summary } = await openTrial(fixture);
  await picker.getByRole('checkbox', { name: /组员 0001/ }).waitFor();
  await form.getByRole('button', { name: '保存功能设置' }).click();
  await form.getByRole('alert').filter({ hasText: /1 至 100/ }).waitFor();
  const search = picker.getByRole('searchbox');
  const pending = async q => {
    await search.fill(q);
    await page.waitForFunction(key => !!window.pendingMemberQueries[key], q);
  };
  const release = q => page.evaluate(key => window.pendingMemberQueries[key](), q);
  for (const [status, message] of [[403,'权限'],[503,'服务']]) {
    await page.route('**/v1/members?**', route => route.fulfill({ status, json: {
      error: { code: 'TEST_FAILURE', message: 'fixture failure' } } }), { times: 1 });
    await search.fill('no-such-member-' + status);
    await picker.getByRole('status').filter({ hasText: new RegExp(message) }).waitFor();
    assert.equal(await picker.getByRole('checkbox').count(), 0);
    await picker.getByRole('button', { name: '重新读取' }).click();
    await picker.getByText('没有匹配的成员。', { exact: true }).waitFor();
  }
  await pending('0001');
  await search.fill('0010');
  await picker.getByRole('checkbox', { name: /组员 0010/ }).waitFor();
  await release('0001');
  assert.equal(await picker.locator('[data-candidates]').innerText().then(value => value.includes('组员 0001')), false);
  await pending('0002');
  await summary.click();
  await release('0002');
  assert.equal(await picker.locator('[data-candidates] input').count(), 0);
  await summary.click();
  await form.getByLabel('开放范围').selectOption('trial');
  await pending('0003');
  if (!await page.locator('#merchantWorkspace').isVisible()) await openSettings(page);
  await Promise.all([page.waitForRequest(request => request.headers()['x-workspace-id'] === other &&
    new URL(request.url()).pathname === '/v1/merchant/features'), page.locator('#merchantWorkspace').selectOption(other)]);
  await release('0003');
  await form.locator('..').locator(':scope > summary').click();
  await form.getByLabel('开放范围').selectOption('trial');
  await picker.getByRole('checkbox', {name:/按钮验收人员/}).waitFor();
  assert.equal(await picker.getByRole('checkbox').count(),1);
  assert.equal(await picker.getByRole('checkbox', {name:/组员/}).count(),0);
});
