import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';

const options = {skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:180000};

async function createAccount(app, type, displayName) {
  const email = randomUUID() + '@example.test';
  const payload = await registrationPayload(app,{email,password:'synthetic-admin-shell-only',displayName,type,workspaceName:displayName});
  const created = await app.inject({method:'POST',url:'/v1/auth/register',payload});
  assert.equal(created.statusCode,201,created.body);
  return created.json();
}

test('the merchant shell lets a dual-role operator work on another customer without moving the merchant workspace', options, async t => {
  const platformOperatorIds = new Set();
  const {page,app,open,act,session,workspace} = await createStudioFixture(t,{platformOperatorIds});
  platformOperatorIds.add(session.account.id);
  const customer = await createAccount(app,'enterprise','独立验收客户');
  const target = customer.workspaces[0].id;
  await open('/merchant#overview',page.getByRole('heading',{name:'工作台',exact:true}));
  const nav = page.locator('#merchantNav');
  await nav.locator('summary').filter({hasText:'平台管理'}).click();
  const group = nav.getByRole('group',{name:'平台管理'});
  const merchantStorage = () => page.evaluate(() => sessionStorage.getItem('fai.live.workspace'));
  assert.equal(await merchantStorage(),workspace);
  await group.getByRole('link',{name:'平台总览'}).click();
  await page.getByRole('heading',{name:'平台总览',exact:true}).waitFor();
  assert.equal(await page.locator('#merchantWorkspace').isDisabled(),true);
  assert.equal(await page.locator('#merchantWorkspace option:checked').textContent(),'平台范围');
  await group.getByRole('link',{name:'客户目录'}).click();
  const filter = page.getByRole('searchbox',{name:'工作区名称或编号'});
  await filter.fill('独立验收');
  const list = await act('筛选平台客户',page.getByRole('button',{name:'搜索客户'}),{method:'GET',path:'/v1/platform/customers'});
  assert.equal(list.request().headers()['x-workspace-id'],undefined);
  await page.getByRole('link',{name:'查看详情：独立验收客户'}).click();
  await page.getByRole('heading',{name:'独立验收客户',exact:true}).waitFor();
  assert.equal(new URL(page.url()).hash,'#platform/customers/'+target);
  assert.equal(await group.getByRole('link',{name:'客户目录'}).getAttribute('aria-current'),'page');
  assert.equal(await merchantStorage(),workspace);

  await page.getByRole('row').filter({hasText:'商品图片'}).getByRole('button',{name:'平台暂停'}).click();
  const confirmation = page.getByRole('dialog',{name:'暂停前台功能'});
  assert.match(await confirmation.textContent(),/独立验收客户/);
  await confirmation.getByLabel('操作理由').fill('验证统一后台的客户作用范围');
  const change = await act('暂停指定客户功能',confirmation.getByRole('button',{name:'确认暂停'}),
    {method:'PUT',path:'/v1/platform/customers/'+target+'/features/image'});
  assert.equal(change.request().headers()['x-workspace-id'],undefined);
  await confirmation.waitFor({state:'detached'});
  const customerTabs = page.getByRole('navigation',{name:'客户工作区页面'});
  await customerTabs.getByRole('link',{name:'操作审计'}).click();
  await page.getByText('验证统一后台的客户作用范围',{exact:true}).waitFor();
  await page.getByRole('link',{name:'返回客户目录'}).click();
  await filter.waitFor();
  assert.equal(await filter.inputValue(),'独立验收');

  await page.setViewportSize({width:390,height:844});
  await page.locator('#merchantPage').selectOption('platform/accounts');
  await page.getByRole('heading',{name:'平台账号',exact:true}).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({width:320,height:800});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator('#merchantPage').selectOption('overview');
  await page.getByRole('heading',{name:'工作台',exact:true}).waitFor();
  assert.equal(await page.locator('#merchantWorkspace').inputValue(),workspace);
});

test('review deep links use the active enterprise, respect membership and recover from temporary read failures', options, async t => {
  const {page,api,app,browser,origin,workspace,open} = await createStudioFixture(t);
  const draft='/v1/studio/pinduoduo-drafts/'+randomUUID();
  const image=await api('POST','/v1/assets',{name:'cover.png',mediaType:'image/png',source:'fixture',purpose:'draft',
    dataBase64:'iVBORw0KGgo='});
  const saved=await api('PUT',draft,{revision:0,title:'验收送审外套',description:'测试棉质面料',specification:'深蓝',sku:'NAV-01',
    images:[{role:'main',assetId:image.id}]});
  const review=await api('POST',draft+'/reviews',{revision:saved.revision});
  const target='/merchant#draft-reviews/'+review.id;
  const endpoint='/v1/merchant/draft-reviews/'+review.id;
  const other=await createAccount(app,'enterprise','另一企业');
  const otherId=other.workspaces[0].id;
  const participant=await createAccount(app,'personal','审核访问验收');
  async function join(account, role) {
    const {token}=await api('POST','/v1/invitations',{email:account.account.email,role});
    const result=await app.inject({method:'POST',url:'/v1/invitations/accept',
      headers:{authorization:'Bearer '+account.token},payload:{token}});
    assert.equal(result.statusCode,200,result.body);
  }
  await join(other,'admin');
  await join(participant,'member');
  async function visit(account, id) {
    const context=await browser.newContext({reducedMotion:'reduce'});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    await seedStudioSession(context,origin,account.token,id);
    const tab=await context.newPage();
    await tab.goto(origin+target,{waitUntil:'commit'});
    return tab;
  }
  await open(target, page.getByRole('heading',{name:'送审版本'}));
  await page.getByText(saved.title,{exact:true}).waitFor();
  await page.route('**'+endpoint,route=>route.fulfill({status:503,json:{error:{code:'WORKSPACE_DATABASE_UNAVAILABLE',message:'服务暂时不可用'}}}),{times:1});
  await page.reload();
  await page.getByRole('heading',{name:'后台读取失败'}).waitFor();
  assert.equal(await page.getByText(saved.title,{exact:true}).count(),0);
  await page.getByRole('button',{name:'重新读取'}).click();
  await page.getByText(saved.title,{exact:true}).waitFor();

  const peer=await visit(other,otherId);
  await peer.getByRole('heading',{name:'记录不可用'}).waitFor();
  assert.equal(await peer.getByText(saved.title,{exact:true}).count(),0);
  const tenant=peer.locator('#merchantWorkspace');
  await tenant.selectOption(workspace);
  await peer.getByRole('heading',{name:'送审记录'}).waitFor();
  assert.equal(new URL(peer.url()).hash,'#draft-reviews');
  assert.equal(await peer.locator('#merchantRole').textContent(),'企业管理员');
  await peer.getByRole('link',{name:'查看送审版本'}).click();
  await peer.getByRole('heading',{name:'送审版本'}).waitFor();
  assert.equal(new URL(peer.url()).hash,'#draft-reviews/'+review.id);
  await peer.getByText(saved.title,{exact:true}).waitFor();
  await api('PATCH','/v1/members/'+other.account.id,{role:'member'});
  await peer.goto(origin+'/merchant#projects/'+randomUUID(),{waitUntil:'commit'});
  await peer.getByRole('heading',{name:'项目管理',exact:true}).waitFor();
  assert.equal(new URL(peer.url()).hash,'#projects');
  assert.equal(await tenant.inputValue(),otherId);
  assert.equal(await peer.getByText(saved.title,{exact:true}).count(),0);
  const ordinary=await visit(participant,workspace);
  await ordinary.getByRole('heading',{name:'当前账号没有管理权限'}).waitFor();
  assert.equal(await ordinary.locator('#merchantNav a').count(),0);
  const denied=await app.inject({url:endpoint,headers:{authorization:'Bearer '+participant.token,'x-workspace-id':workspace}});
  assert.equal(denied.statusCode,403,denied.body);
});

test('an enterprise owner without platform permission cannot open the platform branch or find it in search', options, async t => {
  const {page,open,app,headers,workspace} = await createStudioFixture(t);
  await open('/merchant#overview',page.getByRole('heading',{name:'工作台',exact:true}));
  assert.equal(await page.getByRole('group',{name:'平台管理'}).count(),0);
  await page.getByRole('button',{name:'查找功能'}).click();
  const search = page.getByRole('dialog',{name:'查找功能'});
  await search.getByRole('searchbox').fill('客户目录');
  await search.getByText('没有匹配功能。',{exact:false}).waitFor();
  assert.equal(await search.getByRole('link',{name:'客户目录',exact:true}).count(),0);
  await page.keyboard.press('Escape');
  await open('/merchant#platform/customers/'+workspace,page.getByRole('heading',{name:'当前账号没有平台权限'}));
  assert.equal(await page.getByRole('group',{name:'平台管理'}).count(),0);
  assert.equal((await app.inject({url:'/v1/platform/customers/'+workspace,headers})).statusCode,403);
});

test('a platform-only account enters the independent console and loses access when revoked', options, async t => {
  const platformOperatorIds = new Set();
  const {browser,app,origin} = await createStudioFixture(t,{platformOperatorIds});
  const operator = await createAccount(app,'personal','平台运营');
  platformOperatorIds.add(operator.account.id);
  const context = await browser.newContext({reducedMotion:'reduce'});
  await seedStudioSession(context,origin,operator.token,operator.workspaces[0].id);
  const page = await context.newPage();
  await page.goto(origin+'/merchant');
  await page.getByRole('heading',{name:'平台总览',exact:true}).waitFor();
  assert.equal(new URL(page.url()).pathname,'/merchant');
  const nav = page.locator('#merchantNav');
  assert.equal(await nav.getByRole('link',{name:'成员与邀请'}).count(),0);
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/merchant#members');
  await page.getByRole('heading',{name:'当前账号没有管理权限'}).waitFor();
  assert.equal(await page.locator('#merchantPage').inputValue(),'');
  await page.locator('#merchantPage').selectOption('platform/accounts');
  await page.getByRole('heading',{name:'平台账号',exact:true}).waitFor();
  await page.goto(origin+'/merchant');
  await page.getByRole('heading',{name:'平台总览',exact:true}).waitFor();
  assert.equal(new URL(page.url()).hash,'#platform/overview');
  await page.goto(origin+'/merchant#platform/missing-page');
  await page.getByRole('heading',{name:'未找到平台页面'}).waitFor();
  assert.equal(await page.locator('#merchantPage').inputValue(),'');
  await page.getByRole('link',{name:'返回平台总览'}).click();
  await page.getByRole('heading',{name:'平台总览',exact:true}).waitFor();
  platformOperatorIds.delete(operator.account.id);
  await page.reload();
  await page.getByRole('heading',{name:'当前账号没有平台权限'}).waitFor();
  assert.equal(await page.getByRole('group',{name:'平台管理'}).count(),0);
});
