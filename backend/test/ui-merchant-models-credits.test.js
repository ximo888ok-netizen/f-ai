import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { installModels } from '../src/models.js';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { browserTest, confirm, dialogOf } from '../test-support/admin-console-controls.js';
import { createStudioFixture } from '../test-support/ui-actions.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';

test('merchant model switches govern the customer image, video and chat selectors', browserTest, async t => {
  const probes=[];
  const provider=createServer((req,res)=>{
    probes.push([req.method,req.url]);
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({data:[{id:'fixture-chat'}]}));
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>provider.close(resolve)));
  const {page, open, read, session, workspace, act} = await createStudioFixture(t, {configureProviders(providers) {
    installModels(providers, [
      {id:'photo', model:'fixture-photo', protocol:'openai-images'},
      {id:'film', model:'wan3.0-video', protocol:'wan3-video'},
      {id:'chat', model:'fixture-chat', protocol:'chat-completions',checkModels:true}
    ].map(spec => ({...spec, baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1/'})));
  }});
  page.setDefaultTimeout(30000);
  await page.setViewportSize({width:880,height:640});
  // A workbench administrator may have previously selected a custom billing server.
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify({mode:'remote', baseUrl:'https://unused.invalid'})),
    'fai.admin.v1:' + session.account.id + ':' + workspace + ':connection');
  const row = id => page.getByRole('row').filter({has:page.getByRole('switch', {name:'启用模型 ' + id, exact:true})});
  async function toggle(id, enabled) {
    const route = '/v1/merchant/connections/model/' + id;
    await act('更改模型 ' + id, row(id).getByRole('switch'), {method:'PUT',path:route});
    await row(id).locator('[aria-checked="' + enabled + '"]').waitFor();
    assert.equal((await read('/v1/models')).items.some(model => model.id === id), enabled);
  }
  for (const enabled of [false,true]) {
    await open('/merchant#models', '.admin-shell .adm-table');
    const detail = row('film').locator('details');
    await detail.locator('summary').click();
    assert.match(await detail.innerText(), /1080p/);
    assert.match(await detail.innerText(), /video\.from-image/);
    if (enabled) {
      assert.equal(await row('chat').getByRole('switch').isDisabled(),true);
      await act('检查聊天模型',row('chat').getByRole('button',{name:'测试连通性'}),
        {method:'POST',path:'/v1/merchant/connections/model/chat/check'});
      await row('chat').getByText('连通',{exact:true}).waitFor();
    }
    for (const id of ['photo','film','chat']) await toggle(id,enabled);
    await open('desk/image/advanced','.quick-image-form');
    assert.equal(await page.locator('[name=modelId] option[value=photo]').count(), Number(enabled));
    await open('desk/video/prompt','[data-form=video-prompt]');
    assert.equal(await page.locator('[name=videoModel][value=film]').count(), Number(enabled));
    await open('chat/new','.composer-model');
    await page.waitForFunction(() => !['选择模型','模型加载失败'].includes(document.querySelector('.composer-model').textContent));
    assert.equal(await page.locator('[data-model-id=chat]').count(), Number(enabled));
  }
  assert.deepEqual(probes,[['GET','/v1/models']]);
});

test('merchant wallet and limits read back in the member workbench and enterprise overview', browserTest, async t => {
  const {page,browser,open,app,origin,api,workspace,act} = await createStudioFixture(t);
  page.setDefaultTimeout(30000);
  const email='merchant-wallet@example.test';
  const invite=await api('POST','/v1/invitations',{email,role:'member'});
  const identity=await app.inject({method:'POST',url:'/v1/auth/register',payload:await registrationPayload(app,{
    email,displayName:'额度成员',password:'merchant-wallet-pass',type:'personal'
  })});
  assert.equal(identity.statusCode,201,identity.body);
  const {token,account}=identity.json(), headers={authorization:'Bearer '+token,'x-workspace-id':workspace};
  const accepted=await app.inject({method:'POST',url:'/v1/invitations/accept',headers,payload:{token:invite.token}});
  assert.equal(accepted.statusCode,200,accepted.body);
  await open('/merchant#credits','.admin-shell');
  const dialog=dialogOf(page);
  await page.getByRole('button',{name:'分配或收回积分'}).click();
  await dialog.getByLabel('积分数').fill('21');
  await dialog.getByLabel('调账原因').fill('已核准的制作预算');
  await act('分配积分', dialog.getByRole('button',{name:'确认'}), {method:'POST',path:'/v1/admin/workspace/credits/adjust'});
  await dialog.waitFor({state:'detached'});
  await page.getByRole('row').filter({hasText:'额度成员'}).getByRole('button',{name:'编辑额度'}).click();
  await dialog.getByLabel('累计任务积分上限（留空为不限）').fill('8');
  await confirm(dialog);
  await dialog.waitFor({state:'detached'});
  assert.equal((await app.inject({url:'/v1/credits/limit',headers})).json().limit,8);
  await open('/merchant#overview','.adm-kpi-grid');
  assert.deepEqual(await page.locator('.adm-kpi-val').allTextContents(), ['2','0','500','0']);
  await page.getByText('分配或收回积分',{exact:false}).last().waitFor();
  const memberContext=await browser.newContext({reducedMotion:'reduce'});
  await seedStudioSession(memberContext, origin, token, workspace);
  const memberTab=await memberContext.newPage();
  await memberTab.goto(origin+'/#account');
  const memberBalance=memberTab.locator('[data-fuel-balance]');
  await memberBalance.waitFor();
  assert.equal(await memberBalance.textContent(),'21');
  const memberLimit=memberTab.locator('.fuel-numbers > div').filter({has:memberTab.getByText('额度上限',{exact:true})});
  assert.equal(await memberLimit.locator('dd').textContent(),'8');
  await api('PATCH','/v1/members/'+account.id,{role:'admin'});
  await memberTab.goto(origin+'/merchant#credits');
  await memberTab.locator('.admin-shell .adm-table').first().waitFor();
  assert.equal(await memberTab.getByRole('button',{name:'分配或收回积分'}).count(),0);
  assert.equal(await memberTab.getByRole('button',{name:'编辑额度'}).count(),0);
});
