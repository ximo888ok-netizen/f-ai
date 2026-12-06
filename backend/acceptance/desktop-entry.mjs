import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildAuthTestApp, fixtureCaptchaAnswer, registrationPayload } from '../test-support/identity-fixture.js';

// A second real API represents the user's configured server. Verification
// deliveries stay inside the fixture and the shell keeps its own fresh PGlite.
async function startAccountService(bundle, apiOrigin, shellOrigin) {
  const backend = join(bundle, 'backend');
  const { PGlite } = createRequire(join(backend, 'package.json'))('@electric-sql/pglite');
  const { migrate } = await import(pathToFileURL(join(backend, 'src/db.js')));
  const { buildApp } = await import(pathToFileURL(join(backend, 'src/app.js')));
  const db = new PGlite();
  let app;
  const close = async () => { try { await app?.close(); } finally { await db.close(); } };
  try {
    await migrate(db);
    app = await buildAuthTestApp({db, origins:[shellOrigin]}, buildApp);
    const address = await app.listen({host:'127.0.0.1', port:Number(new URL(apiOrigin).port)});
    assert.equal(address,apiOrigin);
    const account = await registrationPayload(app,{
      email:randomUUID()+'@example.test', password:randomUUID(), type:'enterprise',
      displayName:'独立部署验收', workspaceName:'远端登录验收',
    });
    const registered = await app.inject({method:'POST',url:'/v1/auth/register',payload:account});
    assert.equal(registered.statusCode,201);
    return { id:registered.json().account.id, username:account.username, password:account.password, close };
  } catch (error) { await close(); throw error; }
}

export async function verifyDesktopEntry(entry, config, bundle) {
  const remote = Boolean(config.adminApiBaseUrl);
  assert.equal(entry.hostname,'127.0.0.1');
  assert.equal(entry.search,remote ? '' : '?desktopTrial=1');
  assert.equal(config.desktopTrial,!remote);
  const api = remote ? config.adminApiBaseUrl : entry.origin;
  const endpoint = remote ? '/v1/auth/login' : '/v1/auth/desktop-trial';
  const auth = remote ? await startAccountService(bundle,api,entry.origin) : null;
  let browser;
  try {
    const {chromium} = createRequire(import.meta.url)(process.env.FAI_TEST_PLAYWRIGHT_PATH);
    browser = await chromium.launch({channel:'chrome'});
    const page = await browser.newPage();
    await page.route('**/*',route=>[entry.origin,api].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await page.goto(entry.href);
    const form = page.locator('form[data-auth-mode=login]');
    const identifier = form.getByLabel('用户名或手机号');
    await identifier.waitFor();
    if (remote) {
      assert.equal(await identifier.inputValue(),'');
      // Opening a bookmarked local trial URL must still use the configured account service.
      await page.goto(new URL('?desktopTrial=1',entry).href);
      await form.locator('[data-captcha-image]').waitFor();
      assert.equal(await page.getByRole('button',{name:'登录已有账号'}).count(),0);
      await identifier.fill(auth.username);
      await form.getByLabel('图形验证码',{exact:true}).fill(fixtureCaptchaAnswer);
    } else {
      assert.equal(await identifier.inputValue(),'本机测试账号');
      assert.equal(await form.locator('[name=captchaAnswer]').count(),0);
    }
    await form.getByLabel('密码',{exact:true}).fill(auth?.password ?? '1');
    const [login] = await Promise.all([
      page.waitForResponse(r=>r.url()===api+endpoint && r.request().method()==='POST'),
      form.getByRole('button',{name:'登录',exact:true}).click(),
    ]);
    assert.equal(login.status(),200);
    const session = await login.json();
    if (auth) assert.equal(session.account.id,auth.id);
    await page.locator('.agent-home').waitFor();
    const [me] = await Promise.all([
      page.waitForResponse(r=>r.url()===api+'/v1/auth/me'),
      page.reload(),
    ]);
    assert.equal(me.status(),200);
    assert.equal((await me.json()).account.id,session.account.id);
    console.log('Browser signed in through '+endpoint+' from '+entry.href);
  } finally {
    try { await browser?.close(); } finally { await auth?.close(); }
  }
}
