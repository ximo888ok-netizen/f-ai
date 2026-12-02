import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { seedStudioSession } from '../test-support/studio-browser-session.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const opts = {skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:180000};
const newBase = '[data-form=new-base]';

test('the broadcast protocol identifies shared changes without copying resource IDs, form fields or read-only previews',opts,async t => {
  const {page,origin,workspace} = await createStudioFixture(t);
  await page.goto(origin+'/ready');
  const messages = await page.evaluate(async workspaceId => {
    const {publishWorkspaceUpdate} = await import('/studio/workspace-updates.js');
    const channel = new BroadcastChannel('fai.workspace.updates');
    const received = [];
    const finished = new Promise(resolve => {
      channel.onmessage = ({data}) => {
        received.push(data);
        if (data.kind==='model-added') resolve();
      };
    });
    const id = crypto.randomUUID();
    for (const [method,path] of [
      ['GET','knowledge/bases'], ['POST','knowledge/search'], ['POST','studio/products/export'],
      ['POST','studio/pinduoduo/books/'+id+'/records/inventory/draft-import/preview'],
      ['PUT','studio/pinduoduo-drafts/'+id], ['POST','studio/pinduoduo-drafts/'+id+'/reviews'],
      ['PUT','library/'+id+'/state'], ['PATCH','merchant/models/private-alias/credentials'],
      ['POST','channels/feishu/secret-binding/events'], ['POST','merchant/models'],
    ]) publishWorkspaceUpdate(workspaceId,'/v1/'+path,method);
    await finished;
    channel.close();
    return received;
  },workspace);
  assert.deepEqual(messages,['draft-review','library','model-credentials','model-added'].map(kind=>({workspaceId:workspace,kind})));
});

async function knowledgeTab(context, origin) {
  const page = await context.newPage();
  await page.goto(origin+'/merchant#knowledge',{waitUntil:'domcontentloaded'});
  await page.locator(newBase).waitFor();
  return page;
}

test('only the active workspace receives refresh notices, and another browser or a tab without a channel can reread manually',opts,async t => {
  const {app,page:writer,browser,origin,session,workspace,open,act} = await createStudioFixture(t);
  const payload = await registrationPayload(app,{type:'enterprise',email:'peer-owner@example.test',
    displayName:'第二企业负责人',workspaceName:'第二企业',password:'peer-workspace-test'});
  const registration = await app.inject({method:'POST',url:'/v1/auth/register',payload});
  assert.equal(registration.statusCode,201,registration.body);
  const other = registration.json(), secondWorkspace = other.workspaces[0].id;
  const invited = await app.inject({method:'POST',url:'/v1/invitations',payload:{email:session.account.email,role:'admin'},
    headers:{authorization:'Bearer '+other.token,'x-workspace-id':secondWorkspace}});
  assert.equal(invited.statusCode,201,invited.body);
  await writer.goto(origin+'/ready');
  const joinedUpdate = await writer.evaluate(async ({accountId,token}) => {
    const {requestStudio} = await import('/studio/studio-session.js');
    const channel = new BroadcastChannel('fai.workspace.updates');
    const received = new Promise(resolve=>{channel.onmessage=({data})=>resolve(data);});
    await requestStudio('/v1/invitations/accept',{accountId,method:'POST',body:{token}});
    const update = await received;
    channel.close();
    return update;
  },{accountId:session.account.id,token:invited.json().token});
  assert.deepEqual(joinedUpdate,{workspaceId:secondWorkspace,kind:'members'});
  await open('/merchant#knowledge',newBase);
  const same = await knowledgeTab(writer.context(),origin);
  const switched = await knowledgeTab(writer.context(),origin);
  const [switchedRead] = await Promise.all([
    switched.waitForResponse(r=>new URL(r.url()).pathname==='/v1/knowledge/bases' &&
      r.request().headers()['x-workspace-id']===secondWorkspace),switched.locator('#merchantWorkspace').selectOption(secondWorkspace),
  ]);
  assert.equal(switchedRead.status(),200);
  await switched.locator(newBase+' input[name=name]').fill('第二企业未保存');
  const isolatedBrowser = await createRequire(import.meta.url)(process.env.FAI_TEST_PLAYWRIGHT_PATH).chromium.launch({channel:'chrome'});
  t.after(()=>isolatedBrowser.close());
  const separate = await isolatedBrowser.newContext({reducedMotion:'reduce'});
  const channelOff = await browser.newContext({reducedMotion:'reduce'});
  await channelOff.addInitScript(() => { delete window.BroadcastChannel; });
  for (const context of [separate,channelOff]) {
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    await seedStudioSession(context,origin,session.token,workspace);
  }
  const isolated = await knowledgeTab(separate,origin);
  const disabled = await knowledgeTab(channelOff,origin);
  assert.equal(await disabled.evaluate(()=>typeof BroadcastChannel),'undefined');
  for (const tab of [same,isolated,disabled]) await tab.locator(newBase+' input[name=name]').fill('未保存的知识库名');
  await same.evaluate(() => {
    window.receivedWorkspaceUpdates = [];
    const channel = new BroadcastChannel('fai.workspace.updates');
    channel.onmessage = ({data})=>window.receivedWorkspaceUpdates.push(data);
  });
  await writer.evaluate(async ({accountId,workspaceId}) => {
    const {requestStudio} = await import('/studio/studio-session.js');
    await requestStudio('/v1/feedback',{accountId,workspaceId,method:'POST',
      body:{id:crypto.randomUUID(),category:'suggestion',message:'私人反馈',sharedWithMerchant:false}});
  },{accountId:session.account.id,workspaceId:workspace});
  const name = '仅属于第一企业的知识库';
  await writer.locator(newBase+' input[name=name]').fill(name);
  await act('创建知识库',writer.locator(newBase).getByRole('button',{name:'创建知识库'}),{method:'POST',path:'/v1/knowledge/bases',status:201});
  await writer.waitForURL('**/merchant#knowledge/*');
  const notice = same.locator('.workspace-refresh-notice');
  await notice.waitFor();
  await same.waitForFunction(()=>window.receivedWorkspaceUpdates.length>0);
  assert.deepEqual(await same.evaluate(()=>window.receivedWorkspaceUpdates),[{workspaceId:workspace,kind:'knowledge'}]);
  assert.equal(await same.locator(newBase+' input[name=name]').inputValue(),'未保存的知识库名');
  assert.equal(await writer.locator('.workspace-refresh-notice').count(),0);
  assert.equal(await switched.locator('.workspace-refresh-notice').count(),0);
  assert.equal(await switched.locator(newBase+' input[name=name]').inputValue(),'第二企业未保存');
  const [response] = await Promise.all([same.waitForResponse(r=>new URL(r.url()).pathname==='/v1/knowledge/bases'),notice.click()]);
  assert.equal(response.request().headers()['x-workspace-id'],workspace);
  await same.getByRole('cell',{name,exact:true}).waitFor();
  for (const tab of [isolated,disabled]) {
    assert.equal(await tab.locator('.workspace-refresh-notice').count(),0);
    assert.equal(await tab.locator(newBase+' input[name=name]').inputValue(),'未保存的知识库名');
    await tab.reload({waitUntil:'domcontentloaded'});
    await tab.getByRole('cell',{name,exact:true}).waitFor();
  }
  await writer.goBack();
  await writer.getByRole('cell',{name,exact:true}).waitFor();
  await writer.goto(origin+'/merchant#audit');
  await writer.locator('#merchantContent .live-item').getByText('创建知识库',{exact:true}).waitFor();
});
