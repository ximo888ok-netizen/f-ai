import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createCanvas } from '@napi-rs/canvas';
import { migrate } from '../src/db.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('settings, profile and feedback evidence persist with account scoping and safe retries',async t=>{
  const db=new PGlite();await migrate(db);
  const app=await buildAuthTestApp({db});
  t.after(async()=>{await app.close();await db.close();});
  async function register(type){
    const payload=await registrationPayload(app,{email:randomUUID()+'@example.test',password:'isolated-test-password',type,displayName:'初始昵称',workspaceName:'测试工作区'});
    const result=await app.inject({method:'POST',url:'/v1/auth/register',payload});
    assert.equal(result.statusCode,201,result.body);
    return result.json();
  }
  const first=await register('enterprise'),other=await register('personal');
  const send=async(session,method,url,status,payload)=>{
    const r=await app.inject({method,url,payload,headers:{authorization:'Bearer '+session.token,'x-workspace-id':session.workspaces[0].id}});
    assert.equal(r.statusCode,status,r.body);return r.json();
  };
  await send(first,'PATCH','/v1/auth/me',400,{displayName:'   '});
  await send(first,'PATCH','/v1/auth/me',200,{displayName:'  已修改  '});
  assert.equal((await send(first,'GET','/v1/auth/me',200)).account.displayName,'已修改');
  assert.equal((await send(other,'GET','/v1/auth/me',200)).account.displayName,'初始昵称');
  assert.equal((await send(first,'GET','/v1/auth/sessions',200)).items.filter(s=>s.current).length,1);
  assert.deepEqual((await send(first,'GET','/v1/settings/activity',200)).items,[]);
  assert.deepEqual((await send(first,'GET','/v1/credits/usage',200)).items,[]);
  const pref={chatFontSize:5,chatDetail:'detailed',chatShowChanges:true,chatWelcome:false,chatSendBehavior:'interrupt',userNickname:'小林',replyStyle:'coaching'};
  await send(first,'PATCH','/v1/settings',200,pref);
  assert.deepEqual((await send(first,'GET','/v1/settings',200)).preferences,pref);
  await send(first,'PATCH','/v1/settings',400,{chatSendBehavior:'anything'});
  await send(first,'PATCH','/v1/settings',200,{cloudMemory:false});
  await send(first,'POST','/v1/memory',403,{scope:'personal',content:'助理写入',requestId:randomUUID()});
  assert.equal((await send(first,'POST','/v1/memory',201,{scope:'personal',content:'手动维护'})).content,'手动维护');
  const image=createCanvas(5,5).toBuffer('image/jpeg').toString('base64');
  const payload={id:randomUUID(),message:'长'.repeat(10000),category:'issue',screenshots:[image],diagnostic:{service:'ok',database:'ready'}};
  const saved=await send(first,'POST','/v1/feedback',201,payload);
  assert.equal(saved.screenshotCount,1);
  assert.equal(saved.hasDiagnostic,true);
  assert.equal((await send(first,'POST','/v1/feedback',200,payload)).id,saved.id);
  await send(first,'POST','/v1/feedback',409,{...payload,screenshots:[]});
  await send(first,'POST','/v1/feedback',400,{...payload,id:randomUUID(),screenshots:['fake']});
  await send(first,'POST','/v1/feedback',400,{...payload,screenshots:Array(7).fill(image)});
  await send(first,'POST','/v1/feedback',400,{...payload,message:payload.message+'x'});
  const endpoint='/v1/feedback/'+saved.id+'/evidence';
  assert.deepEqual(await send(first,'GET',endpoint,200),{screenshots:[image],diagnostic:payload.diagnostic});
  await send(other,'GET',endpoint,404);
  await send(first,'GET','/v1/merchant/feedback/'+first.account.id+'/'+saved.id+'/evidence',404);
  const shared=await send(first,'POST','/v1/feedback',201,{...payload,id:randomUUID(),sharedWithMerchant:true});
  assert.deepEqual((await send(first,'GET','/v1/merchant/feedback/'+first.account.id+'/'+shared.id+'/evidence',200)).screenshots,[image]);
});

test('settings directory, profile editor, shortcuts and feedback dialog work in Chrome',{
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:180000
},async t=>{
  const {page,open,read}=await createStudioFixture(t);
  await open('settings','[data-settings-search]');
  const nav=page.getByRole('navigation',{name:'设置目录'});
  assert.deepEqual(await nav.getByRole('heading').allTextContents(),['设置','功能','数据与安全','帮助']);
  assert.equal(await nav.getByRole('link').count(),18);
  await page.getByRole('searchbox',{name:'搜索设置'}).fill('昵称');
  assert.equal(await nav.getByRole('link').count(),1);
  assert.equal(await nav.getByRole('heading').count(),1);
  await nav.getByRole('link',{name:'个人主页'}).click();
  await page.getByRole('button',{name:'编辑昵称'}).click();
  await page.getByLabel('昵称',{exact:true}).fill('未保存');
  await page.locator('[data-cancel-name]').click();
  await page.getByRole('button',{name:'编辑昵称'}).click();
  assert.equal(await page.getByLabel('昵称',{exact:true}).inputValue(),'按钮验收人员');
  await page.getByLabel('昵称',{exact:true}).fill('昵称已生效');
  await page.getByRole('button',{name:'保存昵称'}).click();
  await page.locator('[data-name-preview]').getByText('昵称已生效').waitFor();
  assert.equal((await read('/v1/auth/me')).account.displayName,'昵称已生效');
  await nav.getByRole('link',{name:'快捷键'}).click();
  await page.getByLabel('搜索快捷键').fill('队列');
  await page.getByText('没有匹配的快捷键',{exact:true}).waitFor();
  await page.getByRole('button',{name:'清除搜索'}).click();
  const row=page.locator('tr').filter({hasText:'查找功能'});
  await row.getByRole('button',{name:'移除绑定'}).click();
  await page.keyboard.press('Control+k');
  assert.equal(await page.getByRole('dialog',{name:'查找功能'}).count(),0);
  await page.getByRole('button',{name:'全部恢复'}).click();
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog',{name:'查找功能'}).waitFor();await page.keyboard.press('Escape');
  await nav.getByRole('link',{name:'获取帮助'}).click();
  await page.getByRole('button',{name:'填写反馈'}).click();
  const dialog=page.getByRole('dialog',{name:'填写反馈'});
  assert.equal(await dialog.getByRole('button',{name:'提交反馈'}).isEnabled(),false);
  await dialog.getByLabel('问题描述').fill('这是附图反馈');
  const image=createCanvas(9,9).toBuffer('image/png');
  await dialog.locator('input[type=file]').setInputFiles({name:'反馈.png',mimeType:'image/png',buffer:image});
  await dialog.getByText('1/6',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'智能诊断'}).click();
  await dialog.getByText('服务可用 · 数据库就绪',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'提交反馈'}).click();
  await dialog.getByText('反馈已提交。',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'关闭反馈'}).click();
  await page.getByRole('button',{name:'查看附件与诊断'}).click();
  await page.getByRole('img',{name:'反馈截图 1'}).waitFor();
  await nav.getByRole('link',{name:'对话流'}).click();
  await page.getByLabel('运行时发送').selectOption('interrupt');
  await Promise.all([page.waitForResponse(r=>r.request().method()==='GET' && new URL(r.url()).pathname==='/v1/settings'),
    page.getByRole('button',{name:'保存',exact:true}).click()]);
  assert.equal((await read('/v1/settings')).preferences.chatSendBehavior,'interrupt');
  const routes=['general','profile','credits/details','appearance','shortcuts','personalization','memory','agent','models','assistant','devices',
    'conversation','import','import/computer','data/archived','apps','apps/third-party','security/files','security/audit','about','help'];
  for(const route of routes){
    await open('settings/'+route,'[data-settings-search]');
    assert.equal(await nav.locator('a[aria-current=page]').getAttribute('href'),'#settings/'+route.split('/')[0]);
    assert.equal(await page.locator('#main .live-error').count(),0);
  }
  await page.setViewportSize({width:390,height:844});
  const toggle=page.getByRole('button',{name:'设置目录',exact:true});
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert.equal(await nav.isVisible(),false);
  await toggle.focus();await page.keyboard.press('Enter');
  const search=page.getByRole('searchbox',{name:'搜索设置'});
  await search.fill('排队');await search.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('heading',{name:'对话流',level:1}).waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.id),'settings-page-title');
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await toggle.click();await search.press('Escape');
  assert.equal(await toggle.evaluate(b=>document.activeElement===b),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
});
