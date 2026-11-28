import assert from 'node:assert/strict';
import test from 'node:test';
import { registrationPayload } from '../test-support/identity-fixture.js';
import { createStudioFixture } from '../test-support/ui-actions.js';

const options = { skip: !process.env.FAI_TEST_PLAYWRIGHT_PATH, timeout: 240000 };
const bases = '/v1/knowledge/bases';
const library = '/v1/library';
const form = (page, name) => page.locator(`[data-form="${name}"]`);

test('merchant knowledge shares only granted enterprise documents with the member reference picker', options, async t => {
  const { app, page, api, headers, workspace, open, act } = await createStudioFixture(t);
  page.setDefaultTimeout(30000);
  page.on('dialog', dialog => dialog.accept());
  const email = 'merchant-knowledge-member@example.test';
  const signup = await app.inject({ method:'POST', url:'/v1/auth/register', payload:await registrationPayload(app, {
    type:'personal', email, password:'merchant-knowledge-fixture', displayName:'资料组成员',
  }) });
  assert.equal(signup.statusCode, 201, signup.body);
  const member = signup.json();
  async function memberApi(method, url, space, payload, expected) {
    const response = await app.inject({ method, url, payload,
      headers:{authorization:'Bearer ' + member.token, 'x-workspace-id':space} });
    assert.equal(response.statusCode, expected, response.body);
    return response.body ? response.json() : null;
  }
  const personal = member.workspaces[0].id;
  const invite = await api('POST', '/v1/invitations', {email,role:'member'});
  await memberApi('POST', '/v1/invitations/accept', personal, {token:invite.token}, 200);
  const privateBase = await memberApi('POST', bases, personal, {name:'个人专用手册'}, 201);
  const memory = await memberApi('POST', '/v1/memory', workspace, {scope:'personal',content:'成员私人记忆'}, 201);
  const privateAsset = await memberApi('POST', '/v1/assets', workspace, {name:'成员私人图片',mediaType:'image/png',
    source:'私有文件',purpose:'验收',dataBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUPYAAAAASUVORK5CYII='}, 201);
  const product = await api('POST','/v1/studio/products',{name:'历史关联商品',sku:'HIST-A'});
  const requests = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname.startsWith('/v1/')) requests.push(req);
  });
  await open('/merchant#knowledge', form(page, 'new-base'));
  assert.equal(await page.getByText(privateBase.name).count(), 0);
  for (const url of [bases+'/'+privateBase.id+'/documents', '/v1/memory/'+memory.id+'/changes', '/v1/assets/'+privateAsset.id]) {
    assert.equal((await app.inject({method:'GET',url,headers})).statusCode,404);
  }
  const create = form(page,'new-base');
  await create.getByLabel('知识库名称').fill('商家售后手册');
  const base = await (await act('创建企业知识库', create.getByRole('button'), {method:'POST',path:bases})).json();
  const docs = bases + '/' + base.id + '/documents';
  const add = form(page,'add-doc');
  await add.getByLabel('名称',{exact:true}).fill('换货时限');
  await add.getByLabel('正文',{exact:true}).fill('收货后七天内登记。');
  await add.locator('[name=customerScope]').selectOption(product.id);
  const doc = await (await act('保存企业资料并建索引', add.getByRole('button',{name:'保存文档'}), {method:'POST',path:docs})).json();
  await api('DELETE','/v1/studio/products/'+product.id);
  await page.locator(`[href="#knowledge/${base.id}/${doc.id}"]`).click();
  await page.getByText('编辑文档',{exact:true}).click();
  const edit = form(page,'edit-document');
  await edit.getByLabel('名称',{exact:true}).fill('换货登记时限');
  await edit.getByText('原关联商品（已移除）',{exact:true}).waitFor({state:'attached'});
  const edited = await (await act('编辑知识文档并保留原关联',edit.getByRole('button'),{method:'PATCH',path:docs+'/'+doc.id})).json();
  assert.deepEqual(edited.customerScope,{productId:product.id});
  await page.getByRole('link',{name:'返回知识库',exact:true}).click();
  assert.deepEqual((await memberApi('GET',bases,workspace,undefined,200)).items,[]);
  await memberApi('GET', docs+'/'+doc.id, workspace, undefined, 404);
  const grant = form(page,'grant');
  await grant.locator('select').selectOption(member.account.id);
  await act('授权资料组成员',grant.getByRole('button'),{method:'PUT',path:bases+'/'+base.id+'/grants/'+member.account.id});
  assert.equal((await memberApi('GET',docs+'/'+doc.id,workspace,undefined,200)).name,'换货登记时限');
  assert.ok(requests.every(req => !/^\/v1\/(memory|assets)\b/.test(new URL(req.url()).pathname)));
  assert.ok(requests.filter(req => new URL(req.url()).pathname.startsWith(bases))
    .every(req => req.headers()['x-workspace-id'] === workspace));
  await page.evaluate(({token, workspace}) => {
    sessionStorage.setItem('fai.live.session',token);
    sessionStorage.setItem('fai.live.workspace',workspace);
  }, {token:member.token,workspace});
  await open('chat/new', '.composer-add');
  await page.locator('.composer-add').click();
  await page.locator('[data-category=files]').click();
  const picker = page.locator('#composer-context');
  await picker.getByRole('button',{name:base.name,exact:true}).click();
  await picker.getByRole('button',{name:'换货登记时限',exact:true}).waitFor();
  await memberApi('PATCH',docs+'/'+doc.id,workspace,{name:'成员无权编辑'},403);
  await api('DELETE',bases+'/'+base.id+'/grants/'+member.account.id);
  await memberApi('GET',docs+'/'+doc.id,workspace,undefined,404);
  await api('PATCH','/v1/members/'+member.account.id+'/state',{state:'suspended'});
  const suspendedGrant = await app.inject({method:'PUT',url:bases+'/'+base.id+'/grants/'+member.account.id,headers});
  assert.equal(suspendedGrant.statusCode,404,suspendedGrant.body);
});

test('merchant skill and expert definitions appear in the workbench reference picker with their current state', options, async t => {
  const {page,open,act,read} = await createStudioFixture(t);
  page.setDefaultTimeout(30000);
  page.on('dialog', dialog => dialog.accept());
  const add = async (kind, name, relatedId) => {
    await open('/merchant#library');
    await page.locator('[data-form=library-filter], [data-retry]').first().waitFor();
    assert.equal(await page.locator('[data-retry]').count(), 0, await page.locator('#merchantContent').innerText());
    await page.locator(`[href="#library/new/${kind}"]`).click();
    const editor = form(page,'definition');
    await editor.locator('[name=name]').fill(name);
    await editor.locator('[name=instructions]').fill('核对商品说明与售后条款。');
    if (relatedId) await editor.locator('[name=relatedIds]').selectOption(relatedId);
    return (await act('保存'+name,editor.getByRole('button'),{method:'POST',path:library})).json();
  };
  const skill = await add('skill','条款核对技能');
  const expert = await add('expert','条款核对专家',skill.id);
  const team = await add('team','条款复核组',expert.id);
  const editor = form(page,'definition');
  await page.getByRole('heading',{name:team.name,exact:true}).waitFor();
  await editor.locator('[name=name]').fill('企业条款复核组');
  await act('更名专家团',editor.getByRole('button'),{method:'PUT',path:library+'/'+team.id});
  assert.equal((await read(library+'/'+team.id)).name,'企业条款复核组');
  const picker = page.locator('#composer-context');
  async function expertChoices() {
    await open('chat/new','.composer-add');
    await page.locator('.composer-add').click();
    await picker.locator('[data-category=experts]').click();
    await picker.locator('[data-entry]').first().waitFor();
  }
  await expertChoices();
  await picker.getByRole('button',{name:'企业条款复核组',exact:true}).waitFor();
  await open('/merchant#library/'+skill.id, '[data-library-state]');
  await act('停用挂载技能',page.locator('[data-library-state]'),{method:'PUT',path:library+'/'+skill.id+'/state'});
  await expertChoices();
  for (const name of [expert.name,'企业条款复核组']) assert.equal(await picker.getByRole('button',{name,exact:true}).count(),0);
  await open('library/experts/'+team.id, page.getByRole('heading',{name:'企业条款复核组',exact:true}));
  await page.getByText('关联条目已停用',{exact:true}).waitFor();
  assert.equal(await page.getByRole('link',{name:'带入模型对话'}).count(),0);
  await open('models/expert/'+team.id, page.getByText('此定义或其关联条目当前不可用，请重新选择。'));
  await open('/merchant#library/'+skill.id, '[data-library-state]');
  await act('恢复挂载技能',page.locator('[data-library-state]'),{method:'PUT',path:library+'/'+skill.id+'/state'});
  await expertChoices();
  await picker.getByRole('button',{name:'企业条款复核组',exact:true}).waitFor();
});
