import { openSettings } from '../test-support/studio-menu.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { buildAuthTestApp, fixtureCaptchaAnswer, registrationPayload } from '../test-support/identity-fixture.js';
import { setStudioCookie } from '../test-support/studio-browser-session.js';

const source = path => new URL('../../前端设计审查/' + path, import.meta.url);
const playwright = process.env.FAI_TEST_PLAYWRIGHT_PATH;

test('workbench entry has no inline stylesheet and an initial JS graph of at most 25 modules', async t => {
  const html = await readFile(source('ai.html'), 'utf8');
  const graph = new Set([source('live.js').href]);
  let bytes = 0;
  for (const path of graph) {
    const code = await readFile(new URL(path), 'utf8');
    bytes += Buffer.byteLength(code);
    for (const [, dependency] of code.matchAll(/^(?:import|export)\s+(?:[^\n]*?\bfrom\s*)?['"](\.[^'"]+)['"]/gm)) {
      graph.add(new URL(dependency, path).href);
    }
  }
  t.diagnostic(JSON.stringify({ htmlBytes: Buffer.byteLength(html), initialModules: graph.size, initialJsBytes: bytes }));
  assert.equal((html.match(/<style\b/gi) ?? []).length, 0, 'inline stylesheet blocks');
  assert.ok(graph.size <= 25, [...graph].map(path => path.split('/').at(-1)).join(', '));
});

test('member enters invited workspace, and an expired session preserves the same account’s input', {
  skip: !playwright, timeout: 120000,
}, async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await migrate(db);
  const app = await buildAuthTestApp({ db });
  t.after(() => app.close());
  const register = async (email, type) => {
    const payload = await registrationPayload(app, { email, password: 'studio-session-test-password', type,
      ...(type === 'enterprise' && { workspaceName: '交接验收工作区' }) });
    const response = await app.inject({ method: 'POST', url: '/v1/auth/register', payload });
    assert.equal(response.statusCode, 201, response.body);
    return { ...response.json(), payload };
  };
  const owner = await register('handoff-owner@example.test', 'enterprise');
  const member = await register('handoff-member@example.test', 'personal');
  const invitation = await app.inject({ method: 'POST', url: '/v1/invitations',
    headers: { authorization: 'Bearer ' + owner.token, 'x-workspace-id': owner.workspaces[0].id },
    payload: { email: member.account.email, role: 'member' } });
  assert.equal(invitation.statusCode, 201, invitation.body);
  const accepted = await app.inject({ method: 'POST', url: '/v1/invitations/accept',
    headers: { authorization: 'Bearer ' + member.token, 'x-workspace-id': member.workspaces[0].id },
    payload: { token: invitation.json().token } });
  assert.equal(accepted.statusCode, 200, accepted.body);
  assert.equal((await app.inject({ method: 'PATCH', url: '/v1/settings',
    headers: { authorization: 'Bearer ' + member.token, 'x-workspace-id': owner.workspaces[0].id },
    payload: { rememberConversations: false } })).statusCode, 200);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const browser = await createRequire(import.meta.url)(playwright).chromium.launch({ channel: 'chrome', headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader'] });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(15000);
  await page.addInitScript(() => {
    window.studioAuditMetrics = { lcp: 0, cls: 0, tasks: 0 };
    const collect = (type, update) => new PerformanceObserver(list => list.getEntries().forEach(update)).observe({ type, buffered: true });
    collect('largest-contentful-paint', entry => { window.studioAuditMetrics.lcp = entry.startTime; });
    collect('layout-shift', entry => { if (!entry.hadRecentInput) window.studioAuditMetrics.cls += entry.value; });
    collect('longtask', () => { window.studioAuditMetrics.tasks += 1; });
  });
  const login = async () => {
    await page.locator('[data-captcha-image]:visible').waitFor();
    await page.locator('[name=identifier]').fill(member.payload.username);
    await page.locator('[name=password]').fill(member.payload.password);
    await page.locator('[name=captchaAnswer]').fill(fixtureCaptchaAnswer);
    await page.locator('[data-form=auth] [type=submit]').click();
  };
  await page.goto(origin + '/#chat/new');
  await login();
  const selector = page.locator('#account-menu #workspace-selector');
  const draft = page.locator('#main .agent-composer textarea');
  await draft.waitFor();
  assert.equal(await page.locator('.titlebar :is(a[href="#chat/new"], a[href="#desk/image"], a[href="#account"], #stageSwitcher, #connection)').count(), 0);
  t.diagnostic(JSON.stringify(await page.evaluate(() => window.studioAuditMetrics)));
  if (process.env.FAI_UI_AUDIT_SCREENSHOT) await page.screenshot({ path: process.env.FAI_UI_AUDIT_SCREENSHOT });
  assert.equal(await selector.inputValue(), owner.workspaces[0].id);
  assert.equal((await page.context().cookies(origin + '/v1/auth/me')).find(cookie => cookie.name === 'fai_studio_session')?.expires, -1);
  await page.context().setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  const reconnected = page.waitForResponse(r => r.url() === origin+'/ready' && r.ok());
  await page.context().setOffline(false);
  await reconnected;
  assert.equal(await selector.inputValue(), owner.workspaces[0].id);
  await page.locator('#profile').click();
  assert.equal(await page.getByRole('link', { name: '商家后台', exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await draft.fill('查看我的商品');
  await openSettings(page);
  await selector.selectOption(member.workspaces[0].id);
  const switchDialog = page.getByRole('dialog', { name: '切换工作区' });
  await switchDialog.getByRole('button', { name: '留在当前页' }).click();
  assert.equal(await selector.inputValue(), owner.workspaces[0].id);
  assert.equal(await draft.inputValue(), '查看我的商品');
  await page.context().clearCookies();
  await page.locator('.agent-send').click();
  await page.getByRole('dialog', { name: '登录已过期' }).getByRole('button', { name: '重新登录' }).click();
  await Promise.all([page.getByText('已恢复上次输入', { exact: true }).waitFor({ timeout: 45000 }), login()]);
  await draft.waitFor();
  assert.equal(await draft.inputValue(), '查看我的商品');
  assert.match(page.url(), /#chat$/);

  await page.evaluate(() => { location.hash = 'drafts/new'; });
  const editor = page.locator('[data-form=save-draft]');
  await editor.locator('[name=title]').fill('需保留工作台草稿');
  await editor.getByRole('button', { name: '添加规格' }).click();
  await editor.locator('[name=variant-specification]').fill('附加规格 A');
  await editor.locator('[name=variant-sku]').fill('SKU-REAUTH');
  await page.context().clearCookies();
  await page.locator('#profile').click();
  await page.getByRole('dialog', { name: '登录已过期' }).getByRole('button', { name: '重新登录' }).click();
  await login();
  assert.equal(await editor.locator('[name=title]').inputValue(), '需保留工作台草稿');
  assert.equal(await editor.locator('[name=variant-specification]').inputValue(), '附加规格 A');
  assert.equal(await editor.locator('[name=variant-sku]').inputValue(), 'SKU-REAUTH');

  const picture = { name: 'switch-draft.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ZkAAAAASUVORK5CYII=', 'base64') };
  await page.evaluate(() => { location.hash = 'desk/image'; });
  const quickImage = page.locator('[data-image-mode=quick]');
  const imagePhoto = quickImage.locator('[data-quick-upload=products] .quick-photos li');
  await quickImage.locator('[data-quick-upload=products] input[type=file]').setInputFiles(picture);
  await imagePhoto.waitFor();
  await openSettings(page);
  await selector.selectOption(member.workspaces[0].id);
  await switchDialog.getByRole('button', { name: '留在当前页' }).click();
  assert.equal(await selector.inputValue(), owner.workspaces[0].id);
  assert.match(await imagePhoto.innerText(), /switch-draft\.png/);

  await page.evaluate(() => { location.hash = 'desk/video/quick'; });
  const quickVideo = page.locator('[data-video-quick]');
  const videoPhoto = quickVideo.locator('[data-video-quick-photos] li');
  await quickVideo.locator('[data-video-quick-file]').setInputFiles(picture);
  await videoPhoto.waitFor();
  await openSettings(page);
  await selector.selectOption(member.workspaces[0].id);
  await switchDialog.getByRole('button', { name: '留在当前页' }).click();
  assert.equal(await selector.inputValue(), owner.workspaces[0].id);
  assert.equal(await videoPhoto.locator('button[aria-pressed=true]').getAttribute('aria-label'), '设为首帧：switch-draft.png');
  await videoPhoto.locator('[data-video-quick-remove]').click();
  await videoPhoto.waitFor({ state: 'detached' });
  await openSettings(page);
  await selector.selectOption(member.workspaces[0].id);
  await page.waitForURL('**/#home');
  await page.waitForFunction(id => document.querySelector('#workspace-selector')?.value === id, member.workspaces[0].id);

  const manager = await browser.newPage();
  await setStudioCookie(manager.context(), origin, owner.token);
  await manager.goto(origin + '/#home');
  await manager.locator('#profile:visible').click();
  assert.equal(await manager.locator('a[href^="/merchant"], a[href^="/platform"], a[href^="#admin"]').count(), 0);
});
