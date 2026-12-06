import assert from 'node:assert/strict';
import { randomUUID, scryptSync } from 'node:crypto';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db.js';
import { finishCredits, provisionCredits, reserveCredits } from '../src/wallet.js';

const db = new PGlite();
const workspace = randomUUID(), owner = randomUUID(), peer = randomUUID();
const password = 'example-test-password', captchaAnswer = '48315';
const servers = {};
let desktop;
async function call(method,url,token,payload,expected=200,ws=workspace) {
  const app = url.startsWith('/v1/auth/') ? servers.identity : servers.user;
  const response = await app.inject({method,url,payload,headers:{'x-workspace-id':ws,...token && {authorization:'Bearer '+token}}});
  assert.equal(response.statusCode,expected,url+' '+response.body);
  if (response.statusCode!==204) return response.headers['content-type']?.includes('application/json')?response.json():response.body;
}
async function login(mobile,expected=200) {
  const captcha=await call('GET','/v1/auth/captcha');
  return call('POST','/v1/auth/login',null,{identifier:'owner001',password,captchaId:captcha.id,captchaAnswer,mobile},expected);
}
before(async()=>{
  await migrate(db);
  const options={db,serveStudio:'none',authVerification:{captchaAnswer:()=>captchaAnswer},csLoginOptions:{vault:{}}};
  servers.identity=await buildApp({...options,serviceRole:'admin-api'});
  servers.user=await buildApp({...options,serviceRole:'user-api'});
  const hash='test-salt:'+scryptSync(password,'test-salt',64).toString('hex');
  await db.query("INSERT INTO workspaces(id,name,kind) VALUES($1,'测试工作区','enterprise')",[workspace]);
  for(const [id,name,role] of [[owner,'owner001','owner'],[peer,'peer001','member']]){
    await db.query("INSERT INTO accounts(id,username,email,display_name,password_hash,account_type,phone,email_verified_at,phone_verified_at) VALUES($1,$2,$3,$2,$4,'personal',$5,now(),now())",[id,name,name+'@example.test',hash,id===owner?'+12025550110':'+12025550111']);
    await db.query('INSERT INTO memberships(workspace_id,account_id,role) VALUES($1,$2,$3)',[workspace,id,role]);
    await db.query('INSERT INTO wallets(workspace_id,account_id) VALUES($1,$2)',[workspace,id]);
  }
  desktop=(await login(false)).token;
});
after(async()=>{await Promise.all(Object.values(servers).map(app=>app.close()));await db.close();});

test('mobile enrollment uses same-account credentials, enforces read scope and revokes across both services',async()=>{
  const policy='/v1/auth/mobile-access';
  assert.deepEqual(await call('GET',policy,desktop),{enabled:false,available:true});
  await login(true,403);
  await call('PUT',policy,desktop,{enabled:true});
  const mobile=(await login(true)).token;
  assert.match(mobile,/^mobile_/);
  const sessions=await call('GET','/v1/auth/sessions',desktop);
  assert.ok(sessions.items.some(s=>!s.current && s.mobile));
  const project=randomUUID();
  await db.query("INSERT INTO projects(id,workspace_id,name) VALUES($1,$2,'本组')",[project,workspace]);
  assert.equal((await call('GET','/v1/projects',mobile)).items[0].name,'本组');
  const task=randomUUID(),otherTask=randomUUID();
  for(const [id,account] of [[task,owner],[otherTask,peer]]) {
    await db.query(`INSERT INTO tasks(id,workspace_id,account_id,project_id,capability_id,provider_id,plugin_id,input,request_hash,idempotency_key,state,cost)
      VALUES($1,$2,$3,$4,'model.chat','model:test','models','{}','test',$1::uuid::text,'succeeded',1)`,[id,workspace,account,project]);
  }
  assert.deepEqual((await call('GET','/v1/tasks?groupProjectId='+project,mobile)).items.map(t=>t.id),[task]);
  await call('GET','/v1/tasks/'+task,mobile);
  await call('GET','/v1/tasks/'+otherTask,mobile,undefined,404);
  const chat=randomUUID(),other=randomUUID();
  for(const [id,account] of [[chat,owner],[other,peer]]) await db.query("INSERT INTO agent_conversations(id,workspace_id,account_id,title) VALUES($1,$2,$3,'已同步会话')",[id,workspace,account]);
  assert.deepEqual((await call('GET','/v1/agent/conversations',mobile)).items.map(c=>c.id),[chat]);
  await call('GET','/v1/agent/conversations/'+other,mobile,undefined,404);
  await call('GET','/v1/agent/conversations/'+chat,mobile);
  const asset=randomUUID();
  await db.query("INSERT INTO assets(id,workspace_id,account_id,name,media_type,source,purpose,data,derived_ai) VALUES($1,$2,$3,'图.png','image/png','task','image',decode('89504E470D0A1A0A','hex'),true)",[asset,workspace,owner]);
  assert.equal((await call('GET','/v1/assets/generated',mobile)).items[0].assetId,asset);
  await call('GET','/v1/assets/'+asset+'/content',mobile);
  await db.query('UPDATE assets SET derived_ai=false WHERE id=$1',[asset]);
  await call('GET','/v1/assets/'+asset+'/content',mobile,undefined,404);
  await call('PUT',policy,mobile,{enabled:true},403);
  await call('GET','/v1/credits/membership',mobile,undefined,403);
  await call('DELETE','/v1/agent/conversations/'+chat,mobile,undefined,403);
  await call('GET','/v1/tasks',mobile,undefined,404,randomUUID());
  await call('PUT',policy,desktop,{enabled:false});
  await call('GET','/v1/tasks',mobile,undefined,401);
  await call('PUT',policy,desktop,{enabled:true});
  await call('GET','/v1/auth/me',mobile,undefined,401);
  const replacement=(await login(true)).token;
  await call('POST','/v1/auth/logout',replacement,undefined,204);
  await call('GET','/v1/tasks',replacement,undefined,401);
});

test('browser enables mobile access, signs in on a phone viewport, revokes it and browses wallet details',
  {skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:120000},async t=>{
    const {chromium}=await import(pathToFileURL(process.env.FAI_TEST_PLAYWRIGHT_PATH));
    const app=await buildApp({db,authVerification:{captchaAnswer:()=>captchaAnswer},csLoginOptions:{vault:{}}});
    const origin=await app.listen({host:'127.0.0.1',port:0});
    t.after(()=>app.close());
    await call('PUT','/v1/auth/mobile-access',desktop,{enabled:false});
    await db.query("INSERT INTO agent_conversations(id,workspace_id,account_id,title) VALUES($1,$2,$3,'移动端验收会话')",[randomUUID(),workspace,owner]);
    const browser=await chromium.launch({headless:true});
    t.after(()=>browser.close());
    const desktopPage=await browser.newPage();
    await desktopPage.goto(origin+'/#settings/devices');
    await desktopPage.locator('[name=identifier]').fill('owner001');
    await desktopPage.locator('[name=password]').fill(password);
    await desktopPage.locator('[data-refresh-captcha] img:visible').waitFor();
    await desktopPage.locator('[name=captchaAnswer]').fill(captchaAnswer);
    await desktopPage.locator('[data-auth-mode=login] [type=submit]').click();
    const toggle=desktopPage.getByRole('switch',{name:'允许移动设备远程连接'});
    await toggle.waitFor();
    await desktopPage.locator('#profile').click();
    const accountMenu=desktopPage.locator('#account-menu:popover-open');
    await accountMenu.getByRole('link',{name:'套餐与积分',exact:true}).waitFor();
    const accountBounds=await accountMenu.evaluate(menu=>({
      padding:parseFloat(getComputedStyle(menu).paddingLeft),
      height:menu.getBoundingClientRect().height,
      bottom:menu.getBoundingClientRect().bottom,
      anchor:document.querySelector('#profile').getBoundingClientRect().top,
    }));
    assert.ok(accountBounds.padding>=12&&accountBounds.height<620&&accountBounds.bottom<=accountBounds.anchor);
    await desktopPage.keyboard.press('Escape');
    await accountMenu.waitFor({state:'hidden'});
    await desktopPage.keyboard.press('Control+,');
    const dialog=desktopPage.getByRole('dialog',{name:'设置',exact:true});
    await dialog.getByRole('heading',{name:'隐私',exact:true}).waitFor();
    assert.equal(await dialog.getByRole('navigation',{name:'设置目录'}).getByRole('link').count(),18);
    const clipped=await dialog.locator('.settings-detail > .settings-group').evaluateAll(groups=>
      groups.filter(group=>group.scrollHeight>group.clientHeight+1).map(group=>group.querySelector('h2').textContent));
    assert.deepEqual(clipped,[],'long groups must expand inside the scrollable detail pane');
    await dialog.getByRole('link',{name:'套餐与积分',exact:true}).click();
    const overview=dialog.getByRole('heading',{name:'积分概览',exact:true});
    await overview.waitFor();
    const surface=await overview.evaluate(h=>{
      const style=getComputedStyle(h.closest('section'));
      return {inset:parseFloat(style.paddingInlineStart),shadow:style.boxShadow};
    });
    assert.ok(surface.inset>=15,'settings cards must keep their content away from the border');
    assert.equal(surface.shadow,'none','workbench card elevation must not leak into the settings dialog');
    await dialog.getByRole('button',{name:'关闭设置'}).click();
    assert.equal(await toggle.isChecked(),false);
    await toggle.check();
    await desktopPage.locator('[data-mobile-guide]:visible').waitFor();

    const phone=await browser.newPage({viewport:{width:390,height:844},isMobile:true});
    await phone.goto(origin+'/studio/mobile-companion.html');
    await phone.locator('[name=identifier]').fill('owner001');
    await phone.locator('[name=password]').fill(password);
    await phone.locator('[data-refresh-captcha] img:visible').waitFor();
    await phone.locator('[name=captchaAnswer]').fill(captchaAnswer);
    await phone.getByRole('button',{name:'连接工作台'}).click();
    await phone.getByRole('button',{name:'会话',exact:true}).click();
    await phone.locator('article').filter({hasText:'移动端验收会话'}).getByRole('button',{name:'查看详情'}).click();
    await phone.getByRole('heading',{name:'移动端验收会话'}).waitFor();
    await toggle.uncheck();
    await desktopPage.locator('[data-mobile-guide]').waitFor({state:'hidden'});
    await phone.getByRole('button',{name:'返回会话'}).click();
    await phone.getByRole('button',{name:'连接工作台'}).waitFor();
    await desktopPage.goto(origin+'/#settings/credits');
    await desktopPage.getByRole('heading',{name:'积分概览'}).waitFor();
    await desktopPage.getByRole('link',{name:'消耗明细',exact:true}).click();
    await desktopPage.getByRole('heading',{name:'消耗明细'}).waitFor();
    await desktopPage.getByRole('navigation',{name:'设置目录'}).getByRole('link',{name:'对话流',exact:true}).click();
    const picker=desktopPage.getByRole('combobox',{name:'队列发送方式'});
    await picker.waitFor();
    const appearance=await picker.evaluate(e=>CSS.supports('appearance','base-select')?getComputedStyle(e).appearance:null);
    if(appearance!==null)assert.equal(appearance,'base-select','theme styles must preserve the settings picker on standalone routes');
});

test('trusted receipts, settlement, transfers, reservations and legacy amounts keep wallet composition consistent',async()=>{
  await provisionCredits(db,workspace,owner,10,'legacy-receipt');
  await provisionCredits(db,workspace,owner,20,'plan-receipt','base');
  await provisionCredits(db,workspace,owner,5,'reward-receipt','reward');
  await provisionCredits(db,workspace,owner,5,'reward-receipt','reward');
  await assert.rejects(provisionCredits(db,workspace,owner,5,'reward-receipt','base'),e=>e.code==='CREDIT_REFERENCE_CONFLICT');
  const summary=()=>call('GET','/v1/credits/membership',desktop);
  await db.query("UPDATE wallets SET plan_name='已核实的套餐',plan_expires_at=now()+interval '1 day' WHERE workspace_id=$1 AND account_id=$2",[workspace,owner]);
  const start=await summary();
  assert.deepEqual([start.plan,start.balance,start.base,start.reward,start.unclassified],['已核实的套餐',35,20,5,10]);
  const job={id:randomUUID(),workspace_id:workspace,account_id:owner,cost:8};
  await db.transaction(tx=>reserveCredits(tx,workspace,owner,job.id,job.cost));
  assert.equal((await summary()).available,27);
  await db.transaction(tx=>finishCredits(tx,job,true));
  const used=await summary();
  assert.deepEqual([used.base,used.reward,used.unclassified,used.spent],[17,0,10,'8']);
  assert.equal((await call('GET','/v1/credits/usage',desktop)).items[0].amount,8);
  await call('POST','/v1/credits/allocate',desktop,{memberId:peer,amount:19,reference:'verified-transfer'});
  const sent=await summary();
  assert.deepEqual([sent.balance,sent.base,sent.unclassified],[8,0,8]);
  const received=(await db.query('SELECT balance,base_balance FROM wallets WHERE account_id=$1 AND workspace_id=$2',[peer,workspace])).rows[0];
  assert.deepEqual(received,{balance:19,base_balance:17});
  await db.query("UPDATE wallets SET plan_expires_at=now()-interval '1 day' WHERE workspace_id=$1 AND account_id=$2",[workspace,owner]);
  assert.equal((await summary()).plan,'企业版');
});
