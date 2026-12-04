import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('resource and skill directories preserve edits, favorites and imported skills through Chrome',{
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:150000,
},async t=>{
  const {page,origin,api,db,workspace,session}=await createStudioFixture(t);
  page.setDefaultTimeout(40000);
  const main=page.locator('#main'),dialog=page.locator('dialog[open]');
  await page.goto(origin+'/#resources',{waitUntil:'commit'});
  await page.getByRole('link',{name:'浏览资料库',exact:true}).click();
  await main.getByRole('button',{name:'新建资料',exact:true}).click();
  await dialog.getByLabel('类型').selectOption('md');
  await dialog.getByLabel('名称').fill('验收笔记');
  await dialog.getByRole('button',{name:'创建',exact:true}).click();
  await main.getByRole('heading',{name:'验收笔记.md'}).waitFor();
  await main.locator('summary').filter({hasText:'编辑与共享'}).click();
  await main.getByLabel('正文',{exact:true}).fill('需要回读的正文');
  await main.getByLabel('共享给当前工作区成员').check();
  await main.getByRole('button',{name:'保存',exact:true}).click();
  await main.locator('pre').filter({hasText:'需要回读的正文'}).waitFor();
  await main.getByRole('button',{name:'收藏',exact:true}).click();
  await main.getByRole('button',{name:'取消收藏',exact:true}).waitFor();
  await main.getByRole('link',{name:'返回资料库'}).click();
  await main.getByRole('link',{name:'我的收藏'}).click();
  await main.getByRole('link',{name:/验收笔记/}).waitFor();
  await main.getByRole('button',{name:'网格',exact:true}).click();
  assert.equal(await main.locator('.resource-collection').getAttribute('data-layout'),'grid');
  await page.goto(origin+'/#capabilities/skills',{waitUntil:'commit'});
  await main.getByRole('link',{name:'已安装技能',exact:true}).click();
  await main.getByRole('button',{name:'导入技能包'}).click();
  await dialog.locator('input[type=file]').setInputFiles({name:'SKILL.md',mimeType:'text/markdown',
    buffer:Buffer.from('---\nname: 目录测试技能\ndescription: 导入测试\n---\n按用户要求整理资料。')});
  await dialog.getByRole('button',{name:'预览内容'}).click();
  await dialog.getByRole('button',{name:'确认导入'}).click();
  await main.getByRole('heading',{name:'目录测试技能'}).waitFor();
  await main.getByRole('button',{name:'批量管理'}).click();
  await main.getByRole('checkbox',{name:'选择 目录测试技能'}).check();
  await main.locator('[data-batch-op=disable]').click();
  await main.locator('article').filter({hasText:'目录测试技能'}).getByText(/已停用/).waitFor();
  const entries=await api('GET','/v1/library?kind=skill');
  assert.equal(entries.items.find(e=>e.name==='目录测试技能').enabled,false);
  await page.goto(origin+'/#capabilities/catalog',{waitUntil:'commit'});
  await main.getByRole('searchbox',{name:'搜索插件能力'}).fill('image.main-image');
  const matched=main.locator('details[open]:visible [data-favorite]:visible');await matched.first().waitFor();
  assert.equal(await matched.count(),1);
  await matched.first().click();
  await main.locator('[data-live-favorites] a').first().waitFor();
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin+'/#resources/directory/favorites',{waitUntil:'commit'});
  await main.getByRole('link',{name:/验收笔记/}).waitFor();
  assert.ok(await main.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await db.query(`INSERT INTO workspace_resources(id,workspace_id,account_id,name,kind)
    SELECT gen_random_uuid(),$1,$2,'目录 '||n,'folder' FROM generate_series(1,30) AS n`,[workspace,session.account.id]);
  await main.getByRole('link',{name:'我的资料'}).click();
  await main.getByRole('button',{name:'下一页'}).click();
  await main.getByText('第 2 页',{exact:true}).waitFor();
  assert.equal(await main.getByRole('button',{name:'下一页'}).isDisabled(),true);
  await main.getByRole('button',{name:'上一页'}).click();
  await main.getByText('第 1 页',{exact:true}).waitFor();
  assert.equal(await main.getByRole('button',{name:'上一页'}).isDisabled(),true);
});
