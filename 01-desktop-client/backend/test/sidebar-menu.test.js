import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db.js';

test('sidebar actions open over the rail and edit the correct conversation or group', {
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:90000,
},async t=>{
  const {chromium}=await import(pathToFileURL(process.env.FAI_TEST_PLAYWRIGHT_PATH));
  const db=new PGlite();
  t.after(()=>db.close());
  await migrate(db);
  const [account,workspace,project,recent,grouped,task]=Array.from({length:6},()=>randomUUID());
  const session=randomBytes(32).toString('base64url');
  await db.query("INSERT INTO accounts(id,email,password_hash,display_name,account_type) VALUES($1,'rail@example.test','unused','Rail','personal')",[account]);
  await db.query("INSERT INTO workspaces(id,name,kind) VALUES($1,'侧栏回归','personal')",[workspace]);
  await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES($1,$2,'owner')",[workspace,account]);
  await db.query('INSERT INTO wallets(workspace_id,account_id) VALUES($1,$2)',[workspace,account]);
  await db.query("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [createHash('sha256').update(session).digest('hex'),account]);
  await db.query("INSERT INTO account_settings(workspace_id,account_id,preferences) VALUES($1,$2,'{\"syncAgentConversations\":true}')",[workspace,account]);
  await db.query("INSERT INTO projects(id,workspace_id,name) VALUES($1,$2,'验收分组')",[project,workspace]);
  for(const [id,title,group] of [[recent,'最近会话',null],[grouped,'分组会话',project]]){
    await db.query('INSERT INTO agent_conversations(id,workspace_id,account_id,title,project_id) VALUES($1,$2,$3,$4,$5)',[id,workspace,account,title,group]);
  }
  await db.query(`INSERT INTO tasks(id,workspace_id,account_id,capability_id,provider_id,plugin_id,input,request_hash,idempotency_key,state,cost,record_title)
    VALUES($1,$2,$3,'model.chat','model:test','models','{}','test','test','running',1,'运行中任务')`,[task,workspace,account]);
  const app=await buildApp({db});
  t.after(()=>app.close());
  const url=await app.listen({host:'127.0.0.1',port:0});
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1169,height:850}});
  page.setDefaultTimeout(5000);
  await page.context().addCookies([{name:'fai_studio_session',value:session,url}]);
  await page.goto(url+'/#home');
  const rail=page.locator('[data-rail-items]');
  const row=title=>rail.locator('[data-task-row]').filter({has:page.getByRole('link',{name:title,exact:true})});
  const menu=()=>rail.locator('.rail-menu:popover-open');
  const open=async title=>{
    const item=row(title);
    await item.hover();
    await item.getByRole('button',{name:title+'的操作',exact:true}).click();
    await menu().waitFor();
    return item;
  };
  const brand=page.locator('.sidebar-brand .brand-mark');
  const finder=page.locator('.titlebar-right').getByRole('button',{name:'查找功能',exact:true});
  await finder.waitFor();
  await page.evaluate(()=>{
    document.documentElement.dataset.nativeWindow='true';
    document.querySelector('[data-window-controls]').hidden=false;
  });
  const geometry=await finder.evaluate(e=>{
    const a=e.getBoundingClientRect(),b=e.nextElementSibling.getBoundingClientRect();
    return {gap:b.left-a.right,aligned:Math.abs(a.y+a.height/2-b.y-b.height/2)<2};
  });
  assert.ok(geometry.aligned&&geometry.gap>=0&&geometry.gap<=12);
  const shadows=await page.locator('.titlebar-find-pill,[data-window-command],.more-tools-trigger,#sidebarInboxBtn')
    .evaluateAll(elements=>elements.map(e=>getComputedStyle(e).boxShadow));
  assert.equal(shadows.length,6);
  assert.ok(shadows.every(value=>value==='none'),JSON.stringify(shadows));
  for(const open of [()=>finder.click(),()=>page.keyboard.press('Control+k')]){
    await open();
    const search=page.getByRole('dialog',{name:'查找功能'});
    await search.waitFor();
    await page.keyboard.press('Escape');
    await search.waitFor({state:'hidden'});
  }
  await brand.click();
  assert.equal(new URL(page.url()).hash,'#home');
  assert.equal(await brand.evaluate(e=>e.matches('a,button,[tabindex]')),false);
  await open('最近会话');
  assert.ok(await menu().getByRole('button',{name:'打开文件夹',exact:true}).isDisabled());
  const anchors=await menu().evaluate(e=>{
    const menu=e.getBoundingClientRect(),row=e.closest('[data-task-row]').getBoundingClientRect();
    return {floating:getComputedStyle(e).position==='fixed',height:row.height,right:menu.right,vw:innerWidth};
  });
  assert.ok(anchors.floating && anchors.height<45 && anchors.right<=anchors.vw);
  await page.keyboard.press('Escape');
  await menu().waitFor({state:'hidden'});
  await open('运行中任务');
  assert.ok(await menu().getByRole('button',{name:'归档',exact:true}).isDisabled());
  await page.keyboard.press('Escape');

  const group=rail.locator('[data-project-row="'+project+'"]');
  await group.getByRole('button',{name:'验收分组',exact:true}).click();
  await row('分组会话').getByRole('link').click({button:'right'});
  await menu().getByRole('button',{name:'重命名',exact:true}).click();
  await page.getByRole('textbox',{name:'任务名称'}).fill('分组会话已改名');
  await page.getByRole('button',{name:'保存',exact:true}).click();
  await row('分组会话已改名').waitFor();
  assert.equal(new URL(page.url()).hash,'#home');
  assert.equal((await db.query('SELECT title FROM agent_conversations WHERE id=$1',[grouped])).rows[0].title,'分组会话已改名');
  await open('分组会话已改名');
  await menu().getByRole('button',{name:'批量操作',exact:true}).click();
  await rail.getByText('已选中 1 项').waitFor();
  await rail.locator('[data-record-toolbar]').getByRole('button',{name:'归档',exact:true}).click();
  await row('分组会话已改名').waitFor({state:'hidden'});
  assert.equal((await db.query('SELECT archived FROM agent_conversations WHERE id=$1',[grouped])).rows[0].archived,true);
  await rail.getByRole('button',{name:'退出',exact:true}).click();
  await group.getByRole('button',{name:'验收分组的分组操作'}).click();
  await menu().getByRole('link',{name:'编辑分组',exact:true}).waitFor();
  assert.ok(await menu().getByRole('button',{name:'移除分组',exact:true}).isVisible());
  await page.keyboard.press('Escape');
  await group.locator('.wb-rail-folder-row').hover();
  await group.getByRole('link',{name:'在验收分组新建任务'}).click();
  await page.locator('#chatStage').getByRole('button',{name:'选择项目分组'}).waitFor();
  assert.equal(await page.locator('#chatStage [data-project-label]').textContent(),'验收分组');
});
