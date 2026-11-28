import { registrationPayload } from '../test-support/identity-fixture.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createStudioFixture, setStudioCookie } from '../test-support/ui-actions.js';

const browser = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 300000 };

for (const group of ['image', 'video', 'other']) {
  test('catalog favorites persist for all ' + group + ' capabilities', browser, async t => {
    const { page, open, act, read } = await createStudioFixture(t);
    const catalog = await read('/v1/plugins');
    const plugins = [...catalog.items, catalog.models].filter(plugin =>
      group === 'other' ? !['image', 'video'].includes(plugin.id) : plugin.id === group);
    assert.ok(plugins.length > 0);
    await open('library', '[data-live-favorites]');
    const settings = { method: 'PATCH', path: '/v1/settings' };
    for (const plugin of plugins) {
      const ids = plugin.capabilities.map(capability => capability.id);
      assert.ok(ids.length > 0, plugin.id);
      const first = page.locator('[data-favorite="' + ids[0] + '"]');
      const section = page.locator('#main details').filter({ has: first });
      const summary = section.locator('summary');
      await summary.click();
      const buttons = section.locator('[data-favorite]');
      assert.deepEqual((await buttons.evaluateAll(nodes => nodes.map(button => button.dataset.favorite))).sort(), [...ids].sort());
      for (const id of ids) {
        const favorite = section.locator('[data-favorite="' + id + '"]');
        const add = await act('收藏 ' + id, favorite, settings);
        assert.ok((await add.json()).preferences.favoriteCapabilities.includes(id));
        await favorite.filter({ hasText: /^取消收藏$/ }).waitFor();
        const remove = await act('取消收藏 ' + id, favorite, settings);
        assert.ok(!(await remove.json()).preferences.favoriteCapabilities.includes(id));
        await favorite.filter({ hasText: /^收藏$/ }).waitFor();
      }
      await summary.click();
    }
    assert.deepEqual((await read('/v1/settings')).preferences.favoriteCapabilities, []);
  });
}

test('personal workspace plugin switches and a failed detail can recover', browser, async t => {
  const {page,app,origin,open,act,api,read}=await createStudioFixture(t);
  const catalog = await read('/v1/plugins');
  const id=randomUUID(), url='/v1/copywriting/drafts/'+id;
  await open('copy-drafts/'+id,'[data-retry]');
  await api('PUT',url,{revision:0,title:'恢复后的合成草稿',content:'测试内容'});
  await act('重新读取先前缺失的草稿',page.locator('[data-retry]'),{method:'GET',path:url});
  await page.getByRole('heading',{name:'恢复后的合成草稿'}).waitFor();

  const member=await app.inject({method:'POST',url:'/v1/auth/register',payload:await registrationPayload(app, {
    email:randomUUID()+'@example.test',password:'catalog-personal-fixture',displayName:'个人目录验收',type:'personal',
  })});
  assert.equal(member.statusCode,201,member.body);
  const {token,workspaces}=member.json();
  await setStudioCookie(page.context(), origin, token);
  await page.evaluate(workspace => sessionStorage.setItem('fai.live.workspace', workspace), workspaces[0].id);
  await page.goto('about:blank');
  await open('manager',page.locator('[data-plugin-state]').first());
  for(const plugin of [...catalog.items,catalog.models]){
    const toggle=page.locator('[data-plugin-state="'+plugin.id+'"]');
    for(const enabled of [false,true]){
      const target='/v1/plugins/'+plugin.id+'/state';
      await act('个人工作区插件 '+plugin.id+' '+enabled,toggle,{method:'PUT',path:target});
      const actual=await page.request.get(origin+'/v1/plugins',{headers:{authorization:'Bearer '+token,'x-workspace-id':workspaces[0].id}});
      assert.equal(actual.status(),200);
      const directory=await actual.json();
      assert.equal([...directory.items,directory.models].find(p=>p.id===plugin.id).enabled,enabled);
      await toggle.filter({hasText:enabled?'停用':'启用'}).waitFor();
    }
  }
});
