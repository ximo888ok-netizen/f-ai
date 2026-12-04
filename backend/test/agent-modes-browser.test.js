import assert from 'node:assert/strict';
import test from 'node:test';
import {createStudioFixture} from '../test-support/ui-actions.js';

test('plans wait for confirmation, queued questions stay editable, and assistant history has its own scope',
  {skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:150000},async t=>{
    const calls=[];
    let entered,release;
    const gate=new Promise(resolve=>{release=resolve;});
    const started=new Promise(resolve=>{entered=resolve;});
    const {page,api,origin}=await createStudioFixture(t,{configureProviders(providers){
      providers.set('model:writer',{info:{id:'writer',model:'writer',protocol:'chat-completions',kind:'text',
        capabilities:['model.chat'],streamText:false,toolCalls:true},signature:'writer',supports:c=>c.id==='model.chat',
        async run(task,payload){
          const last=payload.parameters.messages.at(-1).content;
          calls.push({last,payload});
          if(last==='先等我一下'){entered();await gate;}
          return {type:'text',text:'回复「'+last+'」'};
        }});
    }});
    t.after(release);
    const project=await api('POST','/v1/projects',{name:'会话归档项目'});
    await api('PATCH','/v1/settings',{syncAgentConversations:true,chatDetail:'detailed'});
    await page.goto(origin+'/#chat/new/project/'+project.id);
    const input=page.locator('#chatInput'),log=page.locator('.agent-log');
    const send=async text=>{await input.fill(text);await input.press('Enter');};
    const answered=async text=>{
      try{await log.getByText('回复「'+text+'」',{exact:true}).waitFor({timeout:20000});}
      catch(error){t.diagnostic(await page.locator('#chatStage').innerText());t.diagnostic(calls.map(c=>c.last).join(' / '));throw error;}
    };
    await page.getByLabel('对话模式').selectOption('plan');
    await send('拟定步骤');
    await answered('拟定步骤');
    assert.equal(calls[0].payload.parameters.tools,undefined);
    const preview=log.getByRole('button',{name:'查看计划'});
    await preview.click();await page.getByRole('dialog',{name:'执行计划'}).getByRole('button',{name:'关闭'}).click();
    await log.getByRole('button',{name:'按计划执行'}).click();
    await answered('按刚才确认的计划开始执行。');
    assert.equal(await page.getByLabel('对话模式').inputValue(),'act');
    await page.getByLabel('对话模式').selectOption('ask');
    await send('先等我一下');await started;
    await send('待编辑');
    const queue=page.getByRole('region',{name:'待发送消息'});
    await queue.getByText(/待编辑/).waitFor();
    await queue.getByRole('button',{name:'编辑'}).click();
    assert.equal(await input.inputValue(),'待编辑');
    await send('修改后提问');
    await queue.getByText(/修改后提问/).waitFor();
    assert.equal(calls.length,3);
    release();await answered('修改后提问');
    await page.waitForFunction(()=>document.querySelector('.agent-queue').hidden);
    assert.deepEqual(calls.map(c=>c.last),['拟定步骤','按刚才确认的计划开始执行。','先等我一下','修改后提问']);
    assert.equal(calls.at(-1).payload.parameters.tools,undefined);
    await page.getByRole('button',{name:'会话管理'}).click();
    const management=page.getByRole('dialog',{name:'会话管理'});
    await management.getByLabel('名称',{exact:true}).fill('测试计划');
    await management.getByLabel('置顶对话').check();
    await management.getByRole('button',{name:'保存',exact:true}).click();
    await management.waitFor({state:'detached'});
    const records=(await api('GET','/v1/agent/conversations?channel=chat')).items;
    assert.equal(records.length,1);assert.equal(records[0].pinned,true);
    assert.equal(records[0].projectId,project.id);assert.equal(records[0].title,'测试计划');
    await page.getByRole('link',{name:'工作区助理'}).click();
    await page.getByRole('heading',{name:'工作区助理'}).waitFor();
    assert.equal(await log.locator('article').count(),0);
    await send('助理专属提问');await answered('助理专属提问');
    await page.getByRole('button',{name:'历史提问'}).click();
    const history=page.getByRole('dialog',{name:'历史提问'});
    await history.getByText('本次对话的提问').click();await history.getByText('助理专属提问',{exact:true}).last().waitFor();
    assert.equal(await history.getByText('测试计划',{exact:true}).count(),0);
    assert.equal((await api('GET','/v1/agent/conversations?channel=assistant')).items.length,1);
    await history.getByRole('button',{name:'关闭'}).click();
    const resource=await api('POST','/v1/resources',{kind:'file',name:'计划说明',template:'md'});
    await api('PATCH','/v1/resources/'+resource.id,{revision:1,content:'当前资料库里的真实正文'});
    await page.locator('.composer-add').click();
    await page.getByRole('button',{name:'@引用文件',exact:true}).click();
    await page.getByRole('button',{name:'从资料库选择'}).click();
    const picker=page.getByRole('dialog',{name:'引用资料库'});
    await picker.getByLabel('范围').selectOption('mine');
    await picker.getByLabel('搜索资料').fill('计划说明');
    await picker.getByLabel('计划说明.md').check();
    await picker.getByRole('button',{name:'引用已选 1 项'}).click();
    await page.locator('.composer-references').getByText('@计划说明.md').waitFor();
    await send('阅读选定资料');await answered('阅读选定资料');
    assert.ok(calls.at(-1).payload.parameters.messages.some(m=>String(m.content).includes('当前资料库里的真实正文')));
  });
