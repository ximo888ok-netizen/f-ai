import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync,strToU8 } from 'fflate';
import { createStudioFixture } from '../test-support/ui-actions.js';

test('a saved skill source can be reopened, previewed and selectively installed in the library', {
  skip:!process.env.FAI_TEST_PLAYWRIGHT_PATH,timeout:120000,
},async t=>{
  const {page,open,read,act}=await createStudioFixture(t);
  const file=name=>strToU8('---\nname: '+name+'\ndescription: 套件说明\n---\n汇总输入并列出关键问题。');
  await open('capabilities/markets');
  await page.getByRole('link',{name:'添加市场源'}).click();
  const form=page.locator('[data-form=skill-market]');
  await form.locator('[name=zip]').setInputFiles({name:'团队套件.zip',mimeType:'application/zip',buffer:Buffer.from(zipSync({
    'a/SKILL.md':file('汇总技能甲'),'b/SKILL.md':file('汇总技能乙'),
  }))});
  assert.equal(await form.locator('[name=name]').inputValue(),'团队套件');
  await act('保存来源',form.locator('button.primary'),{method:'PUT',path:/^\/v1\/skill-markets\/[a-f0-9-]+$/});
  await page.getByRole('heading',{name:'团队套件',exact:true}).waitFor();
  await page.reload();
  const skill=page.locator('article').filter({has:page.getByText('汇总技能乙',{exact:true})});
  await skill.getByText('查看技能指令').click();
  await skill.getByText('汇总输入并列出关键问题。').waitFor();
  await skill.getByRole('checkbox').check();
  await act('选择性导入技能',page.locator('[data-market-import]'),{method:'POST',path:'/v1/library/import'});
  const installed=(await read('/v1/library?limit=100')).items;
  assert.ok(installed.some(e=>e.name==='汇总技能乙'));
  assert.ok(!installed.some(e=>e.name==='汇总技能甲'));
  await page.getByText('工作区已有同名技能。').waitFor();
  const dir=await mkdtemp(join(tmpdir(),'f-ai-market-')),filePath=join(dir,'SKILL.md');
  await writeFile(filePath,file('来自目录的技能'));
  t.after(async()=>{await unlink(filePath);await rmdir(dir);});
  await page.getByRole('link',{name:'刷新来源'}).click();
  await form.locator('[name=kind]').selectOption('folder');
  await form.locator('[name=folder]').setInputFiles(dir);
  await act('从本地文件夹刷新来源',form.locator('button.primary'),{method:'PUT',path:/^\/v1\/skill-markets\/[a-f0-9-]+$/});
  await page.getByText('来自目录的技能',{exact:true}).waitFor();
  await page.locator('[data-drop-market]').click();
  await act('移除来源',page.locator('dialog button[value=confirm]'),{method:'DELETE',path:/^\/v1\/skill-markets\/[a-f0-9-]+$/});
  await page.getByText('还没有保存的技能来源。').waitFor();
});
