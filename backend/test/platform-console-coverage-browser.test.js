import { menuLink, openSettings } from '../test-support/studio-menu.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fixtureCaptchaAnswer, fixtureIdentity, registrationPayload } from '../test-support/identity-fixture.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { provisionCredits } from '../src/wallet.js';

const options = {skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:300000};
const path = '/v1/platform/customers';
const password = 'platform-coverage-fixture';

async function register(app, name, tag) {
  const email = randomUUID() + '@example.test';
  const created = await app.inject({method:'POST',url:'/v1/auth/register',payload:await registrationPayload(app,{
    email,password,type:'enterprise',workspaceName:name,displayName:tag,
  })});
  assert.equal(created.statusCode,201,created.body);
  return {...created.json(),username:fixtureIdentity(email).username};
}

function controls(page, main) {
  return {
    link: (name, root=main) => root.getByRole('link',{name,exact:true}),
    button: (name, root=main) => root.getByRole('button',{name,exact:true}),
    heading: name => main.getByRole('heading',{name,exact:true}),
    text: name => main.getByText(name,{exact:true}),
    form: name => main.locator('[data-form="'+name+'"]'),
    nav: name => menuLink(page, 'platform', name === '平台总览' ? 'work' : 'records',
      { '平台总览':'overview', '客户目录':'customers', '平台账号':'accounts' }[name]),
    rows: name => main.getByRole('region',{name,exact:true}).locator('tbody tr'),
  };
}

async function capture(page, name) {
  const directory = process.env.FAI_UI_REPORT_DIR;
  if (!directory) return;
  await mkdir(directory,{recursive:true});
  await page.screenshot({path:join(directory,name+'.png')});
}

test('platform navigation, filtering, pagination and customer controls work with saved data', options, async t => {
  const platformOperatorIds = new Set();
  const {app,db,page,origin,session,api,act} = await createStudioFixture(t,{
    platformOperatorIds,
    configureProviders(providers) {
      providers.set('model:coverage-chat',{
        info:{id:'coverage-chat',name:'验收文本通道',model:'coverage-chat',kind:'text',protocol:'chat-completions',capabilities:['model.chat']},
        supports:capability=>capability.id==='model.chat',
        run:async()=>({type:'text',text:'fixture response'}),
      });
    },
  });
  platformOperatorIds.add(session.account.id);
  page.setDefaultTimeout(35000);
  const main = page.locator('#platformContent');
  const {link,button,heading,text,form,nav,rows} = controls(page,main);
  const name = '平台覆盖验证客户';
  const customer = await register(app,name,'Member QA');
  const target = customer.workspaces[0].id;
  const customerPath = path + '/' + target;
  const headers = {authorization:'Bearer '+customer.token,'x-workspace-id':target};
  await provisionCredits(db,target,customer.account.id,150,'coverage-credit');
  await db.query(`INSERT INTO workspaces (id,kind,name,created_at)
    SELECT gen_random_uuid(),'enterprise','分页客户 '||n,'2025-01-01T00:00:00Z'::timestamptz+n*interval '1 second'
    FROM generate_series(1,26) n`);
  await db.query(`INSERT INTO accounts (id,email,password_hash,display_name,account_type,created_at)
    SELECT gen_random_uuid(),gen_random_uuid()::text||'@example.test','inactive-fixture','分页账号 '||n,
      'enterprise','2025-01-01T00:00:00Z'::timestamptz+n*interval '1 second' FROM generate_series(1,26) n`);
  await db.query(`INSERT INTO merchant_events (id,workspace_id,actor_id,scope,action,target_id,detail,request_id,occurred_at)
    SELECT gen_random_uuid(),$1,$2,'identity','invitation.created',n::text,'{}',gen_random_uuid()::text,
      '2025-01-01T00:00:00Z'::timestamptz+n*interval '1 second' FROM generate_series(1,26) n`,[target,customer.account.id]);

  const tasks = [];
  for (let i=0;i<26;i++) {
    const response=await app.inject({method:'POST',url:'/v1/tasks',headers,payload:{
      capabilityId:'model.chat',mode:'chat',parameters:{messages:[{role:'user',content:'隔离用量验证'}]},idempotencyKey:randomUUID(),
    }});
    assert.equal(response.statusCode,202,response.body);
    tasks.push(response.json().id);
  }
  await page.goto(origin+'/platform',{waitUntil:'commit'});
  await heading('平台总览').waitFor();
  await page.locator('.skip').focus();
  await page.keyboard.press('Enter');
  assert.equal(await main.evaluate(element=>element===document.activeElement),true);
  await act('总览进入客户目录',link('查看客户目录'));
  await heading('客户目录').waitFor();
  assert.equal(await rows('客户目录').count(),25);
  await act('客户目录下一页',link('下一页'),{method:'GET',path});
  await link('上一页').waitFor();
  assert.ok(await rows('客户目录').count()<25);
  await act('客户目录上一页',link('上一页'),{method:'GET',path});
  await link('下一页').waitFor();
  await act('返回平台总览',await nav('平台总览'));
  await act('从统计卡进入平台账号',link('平台账号'),{method:'GET',path:'/v1/platform/accounts'});
  await heading('平台账号').waitFor();
  assert.equal(await rows('平台账号').count(),25);
  await act('账号下一页',link('下一页'));
  await link('上一页').waitFor();
  await act('账号上一页',link('上一页'));
  await link('下一页').waitFor();
  const accounts = form('account-filter');
  await accounts.locator('[name=type]').selectOption('personal');
  await act('账号类型空态',button('查找账号',accounts));
  await text('暂无匹配的账号。').waitFor();
  await act('清除账号筛选',button('清除筛选'));
  await link('下一页').waitFor();
  await accounts.locator('[name=query]').fill(customer.account.email);
  await accounts.locator('[name=type]').selectOption('enterprise');
  const matched = await act('按完整邮箱和类型查账号',button('查找账号',accounts),{method:'GET',path:'/v1/platform/accounts'});
  assert.deepEqual((await matched.json()).items.map(item=>item.id),[customer.account.id]);
  await rows('平台账号').filter({hasText:customer.account.id}).waitFor();
  assert.equal(await rows('平台账号').count(),1);
  assert.equal(await text(customer.account.email).count(),0);

  await act('侧栏打开客户目录',await nav('客户目录'));
  const customers = form('customer-filter');
  await customers.locator('[name=kind]').selectOption('agent');
  await act('客户类型空态',button('搜索客户',customers));
  await text('当前筛选条件下没有客户工作区。').waitFor();
  await act('清除客户筛选',link('清除筛选'));
  await link('下一页').waitFor();
  await customers.locator('[name=query]').fill(name);
  await customers.locator('[name=kind]').selectOption('enterprise');
  const directory = await act('按名称与类型查客户',button('搜索客户',customers),{method:'GET',path});
  assert.deepEqual((await directory.json()).items.map(entry => entry.id), [target]);
  const customerLink=link('查看详情：'+name);
  await customerLink.waitFor();
  await act('从目录打开客户详情',customerLink,{method:'GET',path:customerPath});
  await heading(name).waitFor();
  await text('验收文本通道').waitFor();
  await capture(page,'平台客户详情-桌面');
  await act('客户详情返回原筛选',link('返回客户目录'));
  await customerLink.waitFor();
  assert.equal(await customers.locator('[name=query]').inputValue(),name);
  assert.equal(await customers.locator('[name=kind]').inputValue(),'enterprise');
  await act('再次打开客户详情',customerLink);
  await heading(name).waitFor();

  const featureKeys = await main.locator('[data-platform-feature]').evaluateAll(
    buttons=>buttons.map(button=>button.dataset.platformFeature));
  assert.deepEqual(featureKeys,(await api('GET',customerPath)).features.map(feature=>feature.id));
  for (const key of featureKeys) {
    const row = main.locator('tr').filter({has:page.locator('[data-platform-feature="'+key+'"]')});
    const featureName = await row.locator('strong').innerText();
    await row.getByRole('button',{name:'平台暂停',exact:true}).click();
    const scope = page.getByRole('dialog',{name:'暂停前台功能'}).locator('#platform-dialog-scope');
    assert.ok((await scope.innerText()).includes(featureName));
    assert.ok((await scope.innerText()).includes(target));
    await button('取消',page.getByRole('dialog')).click();
    await scope.waitFor({state:'detached'});
  }
  t.diagnostic('核对全部 '+featureKeys.length+' 个功能管控按钮的作用范围');

  const image = main.locator('[data-platform-feature=image]');
  await image.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog',{name:'暂停前台功能'});
  const reason = dialog.locator('[name=reason]');
  assert.equal(await reason.evaluate(element=>element===document.activeElement),true);
  await button('确认暂停',dialog).click();
  assert.equal(await reason.evaluate(element=>element.validity.valueMissing),true);
  await reason.fill('   ');
  await button('确认暂停',dialog).click();
  assert.equal(await reason.evaluate(element=>element.validity.customError),true);
  await act('取消暂停',button('取消',dialog));
  await dialog.waitFor({state:'detached'});
  try {
    await page.waitForFunction(()=>document.activeElement.matches('[data-platform-feature=image]'),undefined,{timeout:5000});
  } catch (error) {
    t.diagnostic('取消弹窗后的焦点 '+await page.evaluate(()=>document.activeElement.outerHTML.slice(0,200)));
    throw error;
  }
  await act('重新打开平台暂停',image);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  await act('打开暂停并验证保存失败',image);
  await reason.fill('模拟保存失败后重试');
  await page.route('**'+customerPath+'/features/image',route=>route.abort(),{times:1});
  await button('确认暂停',dialog).click();
  await dialog.getByRole('alert').filter({hasText:'保存失败'}).waitFor();
  assert.equal(await reason.inputValue(),'模拟保存失败后重试');
  await act('重试并暂停',button('确认暂停',dialog),{method:'PUT',path:customerPath+'/features/image'});
  await dialog.waitFor({state:'detached'});
  assert.equal((await api('GET',customerPath)).features.find(feature=>feature.id==='image').platformDisabled,true);
  await act('打开平台恢复',image);
  const resume = page.getByRole('dialog',{name:'恢复前台功能'});
  await resume.locator('[name=reason]').fill('核对完成，恢复前台');
  await act('保存恢复操作',button('确认恢复',resume),{method:'PUT',path:customerPath+'/features/image'});
  await resume.waitFor({state:'detached'});
  assert.equal((await api('GET',customerPath)).features.find(feature=>feature.id==='image').platformDisabled,false);
  await act('打开视频管控用于冲突验证',main.locator('[data-platform-feature=video]'));
  await dialog.locator('[name=reason]').fill('并发操作时保留的输入');
  await api('PUT',customerPath+'/features/video',{enabled:false,revision:0,reason:'另一窗口先完成'});
  await act('过期版本收到冲突',button('确认暂停',dialog),{method:'PUT',path:customerPath+'/features/video',status:409});
  await dialog.getByRole('alert').filter({hasText:'该操作已由其他平台操作者完成'}).waitFor();
  assert.equal(await dialog.locator('[name=reason]').inputValue(),'并发操作时保留的输入');
  assert.equal(await button('确认暂停',dialog).isDisabled(),true);
  await button('取消',dialog).click();

  const activity = customerPath+'/activity';
  await page.route('**'+activity+'?*',route=>route.abort(),{times:1});
  const tabs = main.getByRole('navigation',{name:'客户工作区页面'});
  await act('任务标签读取失败后保留客户上下文',link('任务记录',tabs));
  await main.getByRole('alert').filter({hasText:'暂无法读取此页记录'}).waitFor();
  await heading(name).waitFor();
  await act('重试读取任务',button('重新读取'),{method:'GET',path:activity});
  await link('下一页').waitFor();
  assert.equal(await rows('任务与语音会话明细').count(),25);
  await act('任务下一页',link('下一页'));
  await link('上一页').waitFor();
  await act('任务上一页',link('上一页'));
  await link('下一页').waitFor();
  const filters=form('activity-filter');
  const taskId=filters.locator('[name=taskId]');
  await taskId.fill('无效编号');
  await button('筛选',filters).click();
  assert.equal(await taskId.evaluate(element=>element.validity.patternMismatch),true);
  await taskId.fill(tasks[0]);
  await filters.locator('[name=start]').fill('2030-01-02');
  const end=filters.locator('[name=end]');
  await end.fill('2030-01-01');
  await button('筛选',filters).click();
  assert.equal(await end.evaluate(element=>element.validity.customError),true);
  await end.fill('2030-01-02');
  await filters.locator('[name=member]').fill('Member QA');
  await filters.locator('[name=state]').selectOption('succeeded');
  await filters.locator('[name=pluginId]').selectOption('models');
  await filters.locator('[name=modelId]').fill('coverage-chat');
  const dated = await act('任务七项筛选',button('筛选',filters),{method:'GET',path:activity});
  const query=new URL(dated.url()).searchParams;
  for (const key of ['taskId','member','state','pluginId','modelId','from','until']) assert.ok(query.has(key), key);
  await text('当前条件下没有任务或实时语音记录。').waitFor();
  await act('清除任务筛选',link('清除筛选'));

  await act('打开积分流水',link('积分流水',tabs),{method:'GET',path:customerPath+'/ledger'});
  await link('下一页').waitFor();
  await act('流水下一页',link('下一页'));
  await link('上一页').waitFor();
  await act('流水上一页',link('上一页'),{method:'GET',path:customerPath+'/ledger'});
  await link('上一页').waitFor({state:'hidden'});
  const trace = link('查看任务').first();
  const traceRoute = new URL(await trace.getAttribute('href'),origin).hash;
  const traced = traceRoute.split('taskId=')[1];
  const queried = await act('从积分流水回查实际任务',trace,{method:'GET',path:activity});
  assert.equal(new URL(queried.url()).searchParams.get('taskId'),traced);
  await rows('任务与语音会话明细').filter({hasText:traced}).waitFor();
  assert.equal(await rows('任务与语音会话明细').count(),1);

  await page.setViewportSize({width:390,height:844});
  await act('打开审计页',link('操作审计',tabs),{method:'GET',path:customerPath+'/audit'});
  const audit = rows('操作审计').filter({hasText:'核对完成，恢复前台'});
  await act('展开审计请求',audit.getByText('查看请求',{exact:true}));
  await audit.getByText('管控版本 2',{exact:true}).waitFor();
  await act('收起审计请求',audit.getByText('查看请求',{exact:true}));
  assert.equal(await audit.locator('details').getAttribute('open'),null);
  await capture(page,'平台操作审计-手机');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await act('审计游标下一页',link('下一页'));
  await link('返回最新').waitFor();
  assert.equal(await audit.count(),0);
  await act('返回最新审计记录',link('返回最新'));
  await audit.waitFor();
  await act('返回客户工作区详情',link('工作区详情',tabs));
  await image.waitFor();

  const {rows:[unavailable]} = await db.query("SELECT id FROM workspaces WHERE name='分页客户 1'");
  await db.query("INSERT INTO workspace_database_routes VALUES($1,'qa-pending',$2,'preparing')",[unavailable.id,randomUUID()]);
  await page.goto(origin+'/platform#customers/'+unavailable.id,{waitUntil:'commit'});
  await text('准备中').waitFor();
  await text('暂无法读取工作区积分。').waitFor();
  await text('暂无法读取前台功能。').waitFor();
  await text('暂无法读取模型通道。').waitFor();
  assert.equal(await main.locator('[data-platform-feature]').count(),0);
  await act('独立库未就绪时打开审计',link('操作审计',tabs));
  await main.getByRole('alert').filter({hasText:'工作区数据库暂不可用'}).waitFor();
});

test('platform login, access denial, navigation recovery and appearance controls work', options, async t => {
  const platformOperatorIds=new Set();
  const {app,browser,page,origin,session,act,read}=await createStudioFixture(t,{platformOperatorIds});
  platformOperatorIds.add(session.account.id);
  page.setDefaultTimeout(35000);
  const main=page.locator('#platformContent');
  const {heading,button,link,nav}=controls(page,main);
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  t.after(release);
  await page.route('**/v1/platform/overview',async route=>{
    await hold;
    return route.fulfill({status:503,json:{error:{code:'DATABASE_UNAVAILABLE',requestId:'coverage-request'}}});
  },{times:1});
  await page.goto(origin+'/platform',{waitUntil:'commit'});
  try {
    await main.getByRole('status').filter({hasText:'正在读取平台数据'}).waitFor();
  } finally { release(); }
  await heading('读取失败').waitFor();
  await main.getByRole('alert').filter({hasText:'coverage-request'}).waitFor();
  await act('点击总览重新读取',button('重新读取'),{method:'GET',path:'/v1/platform/overview'});
  await heading('平台总览').waitFor();
  assert.equal(await heading('平台总览').evaluate(element=>element===document.activeElement),true,'重试后将焦点移回已加载的页面');
  await capture(page,'平台总览-桌面');
  await act('从统计卡进入客户工作区',link('客户工作区'));
  await heading('客户目录').waitFor();
  await act('侧栏进入平台账号',await nav('平台账号'));
  await heading('平台账号').waitFor();
  await act('品牌链接返回总览',page.locator('.merchant-brand'));
  await heading('平台总览').waitFor();

  const theme=page.locator('#themeDialog');
  const themeOpen=page.locator('[data-theme-open]');
  await openSettings(page);
  await act('打开外观和玻璃材质',themeOpen);
  await theme.waitFor();
  for(const mode of ['dark','system','light']) {
    const choice=theme.locator('[name=faiColorMode][value='+mode+']');
    await choice.locator('..').click();
    assert.equal(await choice.isChecked(),true);
  }
  for(const [palette,label] of [['noir','雾灰'],['glass','银白 · 黑曜']]) {
    await theme.getByRole('group',{name:'主题配色'}).getByText(label,{exact:true}).click();
    assert.equal(await theme.locator('[name=faiAppearance][value='+palette+']').isChecked(),true);
  }
  for(const id of ['flow-speed','frost-radius','frost-opacity','frost-saturation']) {
    const slider=theme.locator('#'+id);
    const initial=await slider.inputValue();
    await slider.press('ArrowRight');
    assert.notEqual(await slider.inputValue(),initial,id);
    assert.ok((await theme.locator('output[for="'+id+'"]').textContent()).startsWith(await slider.inputValue()));
  }
  const shadow=theme.getByRole('checkbox',{name:'标题微阴影'});
  await shadow.uncheck();
  assert.equal(await page.locator('html').getAttribute('data-shadow'),'off');
  await act('重置玻璃材质',button('重置材质',theme));
  assert.deepEqual(await theme.locator('input[type=range]').evaluateAll(nodes=>nodes.map(node=>Number(node.value))),[1,28,.56,185]);
  assert.equal(await shadow.isChecked(),true);
  const motion=theme.locator('[data-motion-toggle]');
  await act('暂停工作台动效',motion);
  assert.equal(await page.locator('html').getAttribute('data-motion'),'off');
  await act('播放工作台动效',motion);
  assert.equal(await page.locator('html').getAttribute('data-motion'),'on');
  await act('点击完成关闭材质弹窗',button('完成',theme));
  await theme.waitFor({state:'hidden'});
  const dot=page.locator('.topActions > .glass-presets .dm-track');
  await dot.press('ArrowLeft');
  await page.waitForFunction(()=>document.documentElement.dataset.material==='gray');
  await dot.press('ArrowLeft');
  await page.waitForFunction(()=>document.documentElement.dataset.material==='dark');
  await dot.press('Enter');
  await page.waitForFunction(()=>document.documentElement.dataset.material==='gray');
  const savedTheme=page.waitForResponse(response=>response.request().method()==='PATCH' &&
    new URL(response.url()).pathname==='/v1/settings' && response.request().postDataJSON().theme==='light');
  await dot.press('ArrowRight');
  await page.waitForFunction(()=>document.documentElement.dataset.material==='white');
  assert.equal((await savedTheme).status(),200);
  await openSettings(page);
  await act('再次打开主题',themeOpen);
  await act('关闭主题图标',button('关闭主题选择',theme));
  await theme.waitFor({state:'hidden'});
  await openSettings(page);
  await act('再次打开用于键盘关闭',themeOpen);
  await page.keyboard.press('Escape');
  await theme.waitFor({state:'hidden'});
  assert.equal(await page.locator('.menu-settings').evaluate(element=>element===document.activeElement),true);
  const {preferences}=await read('/v1/settings');
  assert.equal(preferences.theme,'light');

  await act('返回用户工作台',link('返回工作台',page.locator('header')));
  await page.waitForURL(url=>url.pathname==='/' && url.hash==='#home');
  await page.locator('#commerce-directory').waitFor();
  const accountDrawer=await openSettings(page);
  await accountDrawer.locator('[data-account-balance]').filter({hasText:/可用积分/}).waitFor();
  assert.equal(await page.locator('a[href^="/merchant"], a[href^="/platform"], a[href^="#admin"]').count(),0);
  await page.goBack({waitUntil:'commit'});
  await heading('平台总览').waitFor();
  await page.setViewportSize({width:390,height:844});
  await (await nav('平台账号')).click();
  await heading('平台账号').waitFor();
  const searchWidth=await main.locator('[data-form=account-filter] [name=query]').evaluate(element=>element.getBoundingClientRect().width);
  assert.ok(searchWidth>=210,'窄屏账号搜索占满一行');
  await capture(page,'平台账号-手机');
  await page.setViewportSize({width:320,height:760});
  await act('窄屏侧栏访问客户目录',await nav('客户目录'));
  await heading('客户目录').waitFor();
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await openSettings(page);
  await act('退出平台后台',button('退出登录',page),{method:'POST',path:'/v1/auth/logout',status:204});
  await heading('欢迎回来').waitFor();
  assert.equal(await page.locator('#platformPrimary').isVisible(),false);
  assert.equal((await page.context().cookies(origin+'/v1/auth/me')).some(cookie=>cookie.name==='fai_studio_session'),false);

  const denied=await register(app,'无平台权限客户','Account QA');
  const customerContext=await browser.newContext({reducedMotion:'reduce'});
  await seedStudioSession(customerContext,origin,denied.token,denied.workspaces[0].id);
  const client=await customerContext.newPage();
  await client.goto(origin+'/platform',{waitUntil:'commit'});
  await client.getByRole('heading',{name:'当前账号没有平台权限',exact:true}).waitFor();
  await client.getByRole('button',{name:'切换账号',exact:true}).click();
  const form=client.locator('form[data-auth-mode=login]');
  await form.waitFor();
  assert.equal(await client.getByRole('button',{name:'创建账号',exact:true}).count(),0);
  await client.getByRole('button',{name:'绑定旧账号',exact:true}).click();
  await client.getByRole('heading',{name:'绑定旧账号',exact:true}).waitFor();
  await client.getByRole('button',{name:'返回登录',exact:true}).click();
  await form.getByRole('button',{name:'刷新图形验证码',exact:true}).click();
  await form.locator('[data-captcha-image]').waitFor({state:'visible'});
  const scene=client.locator('[data-entry-scene]');
  const compare=scene.getByRole('button',{name:'精修对比',exact:true});
  await compare.press('Space');
  assert.equal(await compare.getAttribute('aria-pressed'),'true');
  await form.locator('[name=identifier]').fill(denied.username);
  await form.locator('[name=password]').fill(password);
  await form.getByRole('button',{name:'显示密码',exact:true}).click();
  assert.equal(await form.locator('[name=password]').getAttribute('type'),'text');
  await form.getByRole('button',{name:'隐藏密码',exact:true}).click();
  assert.equal(await form.locator('[name=password]').getAttribute('type'),'password');
  await form.locator('[name=captchaAnswer]').fill('wrong');
  await form.getByRole('button',{name:'登录',exact:true}).click();
  await form.getByRole('alert').filter({hasText:'图形验证码有误'}).waitFor();
  await form.locator('[data-captcha-image]').waitFor({state:'visible'});
  await form.locator('[name=captchaAnswer]').fill(fixtureCaptchaAnswer);
  await form.getByRole('button',{name:'登录',exact:true}).click();
  await client.getByRole('heading',{name:'当前账号没有平台权限',exact:true}).waitFor();
  await client.getByRole('button',{name:'切换账号',exact:true}).click();
  await form.locator('[data-captcha-image]').waitFor({state:'visible'});
  await form.locator('[name=identifier]').fill(fixtureIdentity(session.account.email).username);
  await form.locator('[name=password]').fill('synthetic-action-fixture');
  await form.locator('[name=captchaAnswer]').fill(fixtureCaptchaAnswer);
  await form.getByRole('button',{name:'登录',exact:true}).click();
  await client.getByRole('heading',{name:'平台总览',exact:true}).waitFor();
  t.diagnostic('图形验证码、普通账号拒绝和平台操作者实际重新登录均已验证');
});
