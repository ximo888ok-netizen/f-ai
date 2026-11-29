import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('platform controls a customer feature through the real shell while customer access stays isolated', {
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout:240000,
}, async t => {
  const platformOperatorIds = new Set();
  const {app,browser,page,origin,session} = await createStudioFixture(t,{platformOperatorIds});
  platformOperatorIds.add(session.account.id);
  page.setDefaultTimeout(40000);
  const name = '平台联调客户';
  const created = await app.inject({method:'POST',url:'/v1/auth/register',payload:await registrationPayload(app,{
    email:randomUUID()+'@example.test',password:'platform-browser-fixture',type:'enterprise',workspaceName:name,displayName:'客户运营',
  })});
  assert.equal(created.statusCode,201,created.body);
  const customer = created.json();
  const workspace = customer.workspaces[0].id;
  const readClient = async () => {
    const response = await app.inject({url:'/v1/plugins',headers:{
      authorization:'Bearer '+customer.token,'x-workspace-id':workspace,
    }});
    assert.equal(response.statusCode,200,response.body);
    return response.json().items.find(item=>item.id==='image');
  };

  await page.goto(origin+'/platform',{waitUntil:'commit'});
  await page.locator('#platformContent').getByRole('heading',{name:'平台总览',exact:true}).waitFor();
  await page.goto(origin+'/platform#accounts',{waitUntil:'commit'});
  const accounts = page.locator('[data-form=account-filter]');
  await accounts.locator('[name=query]').fill(customer.account.id);
  await accounts.getByRole('button',{name:'查找账号',exact:true}).click();
  await page.locator('#platformContent').getByRole('row').filter({hasText:customer.account.id}).waitFor();
  await page.goto(origin+'/platform#customers',{waitUntil:'commit'});
  const search = page.locator('[data-form=customer-filter]');
  await search.locator('[name=query]').fill(name);
  await search.getByRole('button',{name:'搜索客户'}).click();
  await page.locator('#platformContent').getByText(name,{exact:true}).waitFor();
  await page.goto(origin+'/platform#customers/'+workspace,{waitUntil:'commit'});
  await page.locator('#platformContent').getByRole('heading',{name,exact:true}).waitFor();
  await page.getByRole('button',{name:'平台暂停',exact:true}).and(page.locator('[data-platform-feature=image]')).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('[name=reason]').fill('核对供应商状态');
  const [paused] = await Promise.all([
    page.waitForResponse(response=>response.request().method()==='PUT' &&
      new URL(response.url()).pathname==='/v1/platform/customers/'+workspace+'/features/image'),
    dialog.getByRole('button',{name:'确认暂停',exact:true}).click(),
  ]);
  assert.equal(paused.status(),200,await paused.text());
  await dialog.waitFor({state:'detached'});
  assert.equal((await readClient()).enabled,false);
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/platform#customers/'+workspace+'/audit',{waitUntil:'commit'});
  await page.getByText('核对供应商状态',{exact:true}).waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  const auditAction = page.getByRole('cell',{name:'平台暂停前台功能',exact:true});
  assert.equal(await auditAction.evaluate(cell=>getComputedStyle(cell).whiteSpace),'nowrap');
  const actor = page.getByRole('row').filter({has:auditAction}).getByRole('cell').nth(2);
  assert.ok(await actor.evaluate(cell=>cell.getBoundingClientRect().width>=144));

  const context = await browser.newContext({reducedMotion:'reduce'});
  await seedStudioSession(context,origin,customer.token,workspace);
  const client = await context.newPage();
  const decision = client.waitForResponse(response=>new URL(response.url()).pathname==='/v1/platform/context');
  await client.goto(origin+'/platform',{waitUntil:'commit'});
  assert.equal((await decision).status(),403);
  await client.goto(origin+'/#home',{waitUntil:'commit'});
  await client.locator('#profile:visible').waitFor();
  assert.equal(await client.locator('a[href^="/platform"]').count(),0);
  const switchButton = client.locator('[data-scene=image] [data-switch-scene]');
  await switchButton.waitFor();
  assert.equal(await switchButton.isDisabled(),true);
  assert.equal(await switchButton.getAttribute('aria-checked'),'false');
});
