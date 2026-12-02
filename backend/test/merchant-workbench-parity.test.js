import { menuLink } from '../test-support/studio-menu.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { workbenchAreas } from '../../前端设计审查/merchant-workbench.js';
import { merchantMenu, merchantPreferences } from '../../前端设计审查/studio-menus.js';
import { studioRoutes, merchantRoutes } from '../test-support/studio-routes.js';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';
import { registrationPayload } from '../test-support/identity-fixture.js';

test('the merchant directory covers every customer route with an existing management destination', () => {
  const customer = new Set(studioRoutes.filter(route => route !== 'admin'));
  const mapped = new Set();
  for (const [,destination,, entries] of workbenchAreas) {
    assert.ok(merchantRoutes.includes(destination),destination);
    for (const [path] of entries) mapped.add(path.split('/')[0]);
  }
  assert.deepEqual([...mapped].sort(),[...customer].sort());
  const menuRoutes = [...Object.values(merchantMenu), merchantPreferences].flat(2).map(([route]) => route);
  assert.deepEqual(menuRoutes.sort(), [...merchantRoutes].sort());
});

test('separate workbench and merchant tabs share shops and explicitly delivered feedback', {
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout:240000,
}, async t => {
  const {page,browser,app,api,origin,session,workspace} = await createStudioFixture(t);
  page.setDefaultTimeout(30000);
  const member = (await app.inject({method:'POST',url:'/v1/auth/register',payload:await registrationPayload(app,{
    email:'member-'+randomUUID()+'@example.test',password:'merchant-browser-fixture',displayName:'企业测试成员',type:'personal',
  })})).json();
  const invite = await api('POST','/v1/invitations',{email:member.account.email,role:'member'});
  const headers = {authorization:'Bearer '+member.token,'x-workspace-id':workspace};
  const memberRequest = (method,url,payload,scope=workspace) => app.inject({method,url,headers:{...headers,'x-workspace-id':scope},payload});
  assert.equal((await memberRequest('POST','/v1/invitations/accept',{token:invite.token})).statusCode,200);
  const shop = '商户联调店铺';
  await page.goto(origin+'/merchant#shops',{waitUntil:'domcontentloaded'});
  const form = page.locator('[data-form=shop-add]');
  await form.waitFor({timeout:30000});
  await form.getByLabel('店铺名称').fill(shop);
  const [added] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && r.url() === origin+'/v1/desk-shops'),
    form.getByRole('button',{name:'添加店铺'}).click(),
  ]);
  assert.equal(added.status(),201);
  await page.locator('.shop-record').getByText(shop,{exact:true}).waitFor();
  await page.goto(origin+'/#desk/operations/shops',{waitUntil:'commit'});
  await page.locator('.shop-record').getByText(shop,{exact:true}).waitFor();
  await page.goto(origin+'/merchant#workbench',{waitUntil:'commit'});
  await page.locator('[data-surface-search]').fill('生图');
  await page.getByRole('link',{name:'Agent 生图',exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'我的消息',exact:true}).count(),0);
  await page.setViewportSize({width:390,height:844});
  await (await menuLink(page, 'merchant', 'settings', 'feedback')).click();
  const memberContext = await browser.newContext({reducedMotion:'reduce'});
  await seedStudioSession(memberContext, origin, member.token, workspace);
  const front = await memberContext.newPage();
  front.setDefaultTimeout(30000);
  await front.goto(origin+'/#settings/feedback',{waitUntil:'commit'});
  const entry = front.locator('[data-form=feedback]');
  await entry.waitFor({timeout:30000});
  for (const [message,share] of [['仅我自己的记录',false],['发给商家的记录',true]]) {
    await entry.locator('[name=message]').fill(message);
    if (share) await entry.locator('[name=share]').check();
    await entry.getByRole('button',{name:'提交反馈'}).click();
    await front.locator('[data-feedback-history]').getByText(message,{exact:true}).waitFor();
  }
  await page.getByRole('button',{name:'重新读取',exact:true}).click();
  const shared = page.locator('#merchantContent article').filter({hasText:'发给商家的记录'});
  await shared.getByText('回复成员',{exact:true}).click();
  assert.equal(await page.getByText('仅我自己的记录',{exact:true}).count(),0);
  await shared.getByLabel('回复内容').fill('已核对，请查看新的额度。');
  await shared.getByRole('button',{name:'发送回复'}).click();
  await shared.waitFor({state:'detached'});
  await front.reload({waitUntil:'commit'});
  await front.locator('[data-feedback-history]').getByText('已核对，请查看新的额度。',{exact:true}).waitFor();
  const {items} = await api('GET','/v1/merchant/feedback?state=replied');
  assert.equal(items.length,1);
  assert.equal(items[0].memberId,member.account.id);
  assert.equal((await memberRequest('GET','/v1/merchant/feedback')).statusCode,403);
  const privateRecord=(await memberRequest('GET','/v1/feedback')).json().items.find(f=>!f.sharedWithMerchant);
  const privateUrl='/v1/merchant/feedback/'+member.account.id+'/'+privateRecord.id+'/reply';
  assert.equal((await app.inject({method:'PUT',url:privateUrl,headers:{authorization:'Bearer '+session.token,'x-workspace-id':workspace},
    payload:{message:'应拒绝'}})).statusCode,404);
  assert.equal((await memberRequest('GET','/v1/merchant/feedback',undefined,member.workspaces[0].id)).statusCode,403);
});

test('merchant product, operations and customer editors use the front-end business records', {
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout:240000,
}, async t => {
  const {page,origin,read} = await createStudioFixture(t);
  page.setDefaultTimeout(60000);
  await page.goto(origin+'/merchant#overview',{waitUntil:'commit'});
  await page.getByText('暂无待审草稿',{exact:true}).waitFor();
  const failedSchedules = '**/v1/merchant/schedules?state=failed&limit=1';
  await page.route(failedSchedules, route=>route.fulfill({status:503,json:{message:'temporarily unavailable'}}));
  await page.reload({waitUntil:'commit'});
  await page.getByText('暂时无法读取',{exact:true}).waitFor();
  assert.equal(await page.getByText('暂无派发失败记录',{exact:true}).count(),0);
  await page.unroute(failedSchedules);
  await page.getByRole('link',{name:'查看商品草稿',exact:true}).click({noWaitAfter:true});
  await page.getByRole('heading',{name:'商品草稿审核',exact:true}).waitFor();
  await page.goto(origin+'/merchant#products',{waitUntil:'domcontentloaded'});
  const product = page.locator('[data-form=new-product]');
  await product.getByLabel('SKU').fill('MERCHANT-PARITY');
  await product.getByLabel('商品名称').fill('双端商品');
  await product.getByRole('button',{name:'创建商品'}).click();
  await page.getByRole('heading',{name:'双端商品',exact:true}).waitFor();
  const catalog = await read('/v1/studio/products');
  assert.ok(catalog.items.some(p => p.sku === 'MERCHANT-PARITY'));
  assert.equal(await page.getByRole('link',{name:'平台草稿',exact:true}).getAttribute('href'),'/#drafts');
  await page.goto(origin+'/merchant#commerce',{waitUntil:'commit'});
  const book = page.locator('[data-form=book]');
  await book.getByLabel('店铺或台账名称').fill('双端经营台账');
  await book.getByRole('button',{name:'创建台账'}).click();
  await page.getByRole('heading',{name:'双端经营台账',exact:true}).waitFor();
  assert.ok((await read('/v1/studio/pinduoduo/books')).items.some(b => b.name === '双端经营台账'));
  await page.goto(origin+'/merchant#commerce/books',{waitUntil:'commit'});
  await page.locator('#merchantContent').getByRole('link',{name:'投放收益测算',exact:true}).click();
  assert.equal(new URL(page.url()).pathname,'/merchant');
  const roi=page.locator('[data-form=roi]');
  for (const [name,value] of Object.entries({priceMinor:2000,unitCostMinor:500,units:5,feesMinor:500,adSpendMinor:1000})) {
    await roi.locator('[name='+name+']').fill(String(value));
  }
  const result = page.waitForResponse(r=>new URL(r.url()).pathname==='/v1/studio/roi' && r.request().method()==='POST');
  await roi.getByRole('button',{name:'计算',exact:true}).click();
  assert.deepEqual(await (await result).json(),{revenueMinor:10000,productCostMinor:2500,contributionMinor:6000,roas:10});
  await page.getByRole('heading',{name:'测算结果',exact:true}).waitFor();
  await page.goto(origin+'/merchant#customer/replies',{waitUntil:'commit'});
  const create = page.locator('[data-form=new-reply]');
  await create.getByLabel('标题').fill('商品签收');
  await create.getByLabel('场景').fill('签收');
  await create.getByLabel('内容').fill('请核对商品包装。');
  await create.getByRole('button',{name:'新增话术'}).click();
  await page.getByText('商品签收',{exact:true}).waitFor();
  await page.goto(origin+'/#customer/replies',{waitUntil:'commit'});
  await page.getByText('商品签收',{exact:true}).waitFor();
});
