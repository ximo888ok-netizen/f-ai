import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from '../src/app.js';
import { migrate } from '../src/db.js';
import { makeConversationMarkdown } from '../../前端设计审查/live-agent-export.js';
import { panelWebAddress } from '../../前端设计审查/live-agent-panel-browser.js';

test('Markdown exports only selected published messages in thread order',()=>{
  const thread={title:'中文 | 主题\n # 标题',messages:[
    {requestId:'user',role:'user',content:{text:'只导出这段',refs:[{name:'本地#文件.md',content:'内部提取信息'}]}},
    {requestId:'other',role:'assistant',content:{text:'未选择文本'}},
    {requestId:'running',role:'assistant',content:{text:'临时正文',status:'running'}},
    {requestId:'system',role:'system',content:{text:'内部提示'}},
    {requestId:'last',role:'assistant',content:{text:'```js\nconst a = 1;\n```'}},
  ]};
  const result=makeConversationMarkdown(thread,new Set(['last','running','system','user']));
  assert.match(result.filename,/^对话-中文 .*\.md$/);
  assert.doesNotMatch(result.filename,/[|\r\n]/);
  assert.match(result.text,/用户[\s\S]+本地\\#文件\.md[\s\S]+助理[\s\S]+```js/);
  assert.doesNotMatch(result.text,/未选择文本|临时正文|内部提示|内部提取信息/);
  assert.equal(makeConversationMarkdown(thread,new Set(['running'])),null);
  assert.equal(panelWebAddress('example.test/path'),'https://example.test/path');
  assert.match(panelWebAddress('搜索关键词'),/^https:\/\/www\.bing\.com\/search\?q=/);
  for(const value of ['file:///C:/Windows/','javascript:alert(1)','https://user:pass@example.test']){
    assert.throws(()=>panelWebAddress(value));
  }
});

test('search, selected download and workspace tools work beside a saved conversation',{
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:90000,
},async t=>{
  const {chromium}=await import(pathToFileURL(process.env.FAI_TEST_PLAYWRIGHT_PATH));
  const db=new PGlite();
  t.after(()=>db.close());
  await migrate(db);
  const [account,workspace,thread]=Array.from({length:3},()=>randomUUID());
  const messages=[randomUUID(),randomUUID(),randomUUID()],token=randomBytes(32).toString('base64url');
  await db.query("INSERT INTO accounts(id,email,password_hash,display_name,account_type) VALUES($1,'dock@example.test','unused','Desktop','personal')",[account]);
  await db.query("INSERT INTO workspaces(id,name,kind) VALUES($1,'对话验收工作区','personal')",[workspace]);
  await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES($1,$2,'owner')",[workspace,account]);
  await db.query('INSERT INTO wallets(workspace_id,account_id) VALUES($1,$2)',[workspace,account]);
  await db.query("INSERT INTO sessions(token_hash,account_id,expires_at) VALUES($1,$2,now()+interval '1 hour')",
    [createHash('sha256').update(token).digest('hex'),account]);
  await db.query("INSERT INTO account_settings(workspace_id,account_id,preferences) VALUES($1,$2,'{\"syncAgentConversations\":true}')",[workspace,account]);
  const app=await buildApp({db});
  t.after(()=>app.close());
  const url=await app.listen({host:'127.0.0.1',port:0});
  const request=async (path,body)=>{
    const reply=await app.inject({method:'POST',url:path,payload:body,headers:{authorization:'Bearer '+token,'x-workspace-id':workspace}});
    assert.equal(reply.statusCode,201,reply.body);
  };
  const root='/v1/agent/conversations';
  await request(root,{id:thread,title:'文档任务'});
  for(const [i,role,text] of [[0,'user','关键字：第一条'],[1,'assistant','未选内容'],[2,'assistant','关键字：第三条']]){
    await request(root+'/'+thread+'/messages',{requestId:messages[i],role,content:{text,status:'complete'}});
  }
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.context().addCookies([{name:'fai_studio_session',value:token,url}]);
  await page.goto(url+'/#chat/thread/'+thread);
  assert.equal(await page.getByRole('link',{name:'跳到工作区',exact:true}).count(),0);
  const actions=page.locator('.agent-conversation-actions');
  await actions.getByRole('button',{name:'对话内搜索'}).waitFor();
  const menu=page.getByRole('menu');
  const edit=page.getByRole('button',{name:'编辑(E)',exact:true});
  await edit.focus();
  await page.keyboard.press('ArrowDown');
  const undo=menu.getByRole('menuitem',{name:'撤销',exact:true});
  await undo.waitFor();
  assert.ok((await undo.boundingBox()).height>=32);
  assert.equal(await undo.evaluate(item=>item===document.activeElement),true);
  assert.equal(await undo.locator('kbd').textContent(),'Ctrl Z');
  await page.keyboard.press('ArrowRight');
  await menu.getByRole('menuitem',{name:'回到工作台',exact:true}).waitFor();
  await page.keyboard.press('ArrowRight');
  await menu.getByRole('menuitem',{name:'查找功能',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await page.keyboard.press('Control+f');
  await page.getByRole('searchbox',{name:'搜索本次会话'}).fill('关键字');
  await actions.getByText('1 / 2',{exact:true}).waitFor();
  await actions.getByRole('button',{name:'下一条匹配',exact:true}).click();
  await actions.getByText('2 / 2',{exact:true}).waitFor();
  await actions.getByRole('button',{name:'关闭搜索',exact:true}).click();
  await actions.getByRole('button',{name:'选择消息导出为 Markdown',exact:true}).click();
  await page.locator('#chatStage .agent-composer').waitFor({state:'hidden'});
  await page.getByRole('checkbox',{name:'选择用户消息 1',exact:true}).check();
  await page.getByRole('checkbox',{name:'选择助理消息 3',exact:true}).check();
  const downloaded=page.waitForEvent('download');
  await page.getByRole('button',{name:'打包成 MD 文件',exact:true}).click();
  const file=await downloaded;
  assert.equal(file.suggestedFilename(),'对话-文档任务.md');
  const content=await readFile(await file.path(),'utf8');
  assert.match(content,/第一条[\s\S]+第三条/);
  assert.doesNotMatch(content,/未选内容/);
  await page.locator('#chatStage .agent-composer').waitFor();
  await page.keyboard.press('Control+Shift+b');
  const panel=page.getByRole('complementary',{name:'右侧面板'});
  await panel.getByRole('button',{name:'查看变更'}).click();
  await panel.getByRole('tab',{name:'变更',exact:true}).waitFor();
  await panel.getByRole('button',{name:'新标签页',exact:true}).click();
  await panel.getByRole('button',{name:'打开浏览器',exact:true}).click();
  await panel.getByRole('textbox',{name:'网址或搜索'}).fill(url+'/health');
  await panel.getByRole('textbox',{name:'网址或搜索'}).press('Enter');
  await panel.getByRole('link',{name:'在系统浏览器打开'}).waitFor();
  const left=page.getByRole('separator',{name:'调节右侧面板宽度（左侧）',exact:true});
  const right=page.getByRole('separator',{name:'调节右侧面板宽度（右侧）',exact:true});
  const panelWidth=async()=>Math.round((await panel.boundingBox()).width);
  async function drag(separator,delta){
    const box=await separator.boundingBox(),x=box.x+box.width/2,y=box.y+80;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+delta,y,{steps:8});await page.mouse.up();
  }
  const initial=await panelWidth();
  await drag(left,-60);
  assert.equal(await panelWidth(),initial+60);
  await drag(right,-42);
  assert.equal(await panelWidth(),initial+18);
  assert.equal(await right.getAttribute('aria-valuenow'),String(initial+18));
  assert.equal(await page.evaluate(()=>localStorage.getItem('fai.studio.rightPanelWidth.v1')),String(initial+18));
  await left.focus();
  await left.press('ArrowLeft');
  assert.equal(await panelWidth(),initial+30);
  await right.dblclick();
  assert.equal(await panelWidth(),initial);
  await panel.getByRole('button',{name:'展开面板'}).click();
  assert.equal(await page.locator('.agent-dock-chat').isVisible(),false);
  assert.equal(await left.isVisible(),false);
  assert.equal(await right.isVisible(),false);
  await panel.getByRole('button',{name:'关闭面板'}).click();
  await actions.waitFor();
  const sidebar=page.locator('#appSidebar');
  const sidebarBefore=Math.round((await sidebar.boundingBox()).width);
  const sidebarGrip=page.getByRole('separator',{name:'拖拽调节侧边栏宽度',exact:true});
  await drag(sidebarGrip,45);
  assert.equal(Math.round((await sidebar.boundingBox()).width),sidebarBefore+45);
  await sidebarGrip.dblclick();
  assert.equal(Math.round((await sidebar.boundingBox()).width),sidebarBefore);
  assert.deepEqual(errors,[]);
});

test('terminal streams input and output in its own tab and closes its desktop session', {
  skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 15000,
}, async t => {
  const { chromium } = await import(pathToFileURL(process.env.FAI_TEST_PLAYWRIGHT_PATH));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const db = new PGlite();
  t.after(() => db.close());
  const app = await buildApp({ db });
  t.after(() => app.close());
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const page = await browser.newPage();
  await page.goto(url);
  await page.evaluate(async () => {
    const { mountPanelTerminal } = await import('/studio/live-agent-panel-terminal.js');
    const bridge = new EventTarget();
    const reply = (id, state, data) => bridge.dispatchEvent(new MessageEvent('message', { data: { panelTerminal: id, state, data } }));
    window.__faiProjectPanel = true;
    (window.chrome ??= {}).webview = bridge;
    window.terminalCommands = [];
    bridge.postMessage = wire => {
      const command = JSON.parse(wire.slice('panel-terminal:'.length));
      window.terminalCommands.push(command);
      if (command.action === 'start') {
        reply(command.id, 'started', 'C:\\TestProject');
        reply(command.id, 'output', btoa('C:\\TestProject> '));
      }
      if (command.action === 'input') reply(command.id, 'input', '');
    };
    window.terminalController = new AbortController();
    const container = document.createElement('div');
    container.style.cssText = 'position:fixed;z-index:9999;inset:100px 0 0;display:flex';
    document.body.append(container);
    const { randomUUID } = crypto;
    mountPanelTerminal(container, { workspace: { id: randomUUID.call(crypto) }, account: { id: randomUUID.call(crypto) } },
      { id: randomUUID.call(crypto) }, window.terminalController.signal);
  });
  await page.getByText('CMD · C:\\TestProject', { exact: true }).waitFor();
  await page.getByText('C:\\TestProject>', { exact: true }).waitFor();
  await page.keyboard.type('cd');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.terminalController.abort());
  const messages = await page.evaluate(() => window.terminalCommands);
  const start = messages.find(message => message.action === 'start');
  assert.equal('administrator' in start, false);
  assert.ok(start.rows >= 2 && start.columns >= 2);
  assert.equal(messages.filter(message => message.action === 'input').map(message => message.data).join(''), 'cd\r');
  assert.deepEqual(messages.at(-1), { action: 'close', id: start.id });
});
