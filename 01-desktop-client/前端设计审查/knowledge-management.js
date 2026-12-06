import { action, confirmDialog, field, form, grid, h, heading, input, item, link, list, panel, path, select } from './live-ui.js';
import { uploadDocumentForm, saveKnowledgeDocument } from './knowledge-forms.js';

export async function manageKnowledgeBase(ctx, id, prefix = 'resources') {
  const root = '/v1/knowledge/bases';
  const endpoint = root + '/' + path(id);
  const documents = endpoint + '/documents';
  const route = prefix + '/' + path(id);
  const grantsAllowed = ctx.manager && ctx.enterprise;
  const [bases, docs, members, grants, products] = await Promise.all([
    ctx.all(root), ctx.all(documents), grantsAllowed ? ctx.all('/v1/members') : [],
    grantsAllowed ? ctx.all(endpoint + '/grants') : [], ctx.manager ? ctx.all('/v1/studio/products') : [],
  ]);
  const base = bases.find(record => record.id === id);
  if (!base) throw new Error('当前工作区无法访问这个知识库。');
  const roster = new Map(members.map(member => [member.id, member]));
  const granted = new Set(grants.map(grant => grant.accountId));
  const eligible = members.filter(member => member.role === 'member' && member.state === 'active' && !granted.has(member.id));
  const index = prefix === 'resources' ? 'resources/manage' : prefix;

  ctx.html(heading(base.name) + '<div class="live-row">' + link('返回知识库清单', index) +
    (prefix === 'resources' ? link('返回知识库', route) : '') + link('文档分类', route + '/categories') + '</div>' +
    panel('已上传文档', list(docs, doc => item(doc.name, doc.category,
      link('阅读', route + '/' + path(doc.id)) + (ctx.manager ? action('删除', 'delete-document', doc.id) : '')))) +
    (ctx.manager ? grid(panel('添加文本资料', uploadDocumentForm(products)),
      panel('库设置', form('rename-base', field('知识库名称', input('name', 'required maxlength="120" value="' + h(base.name) + '"')),
        '保存名称') + action('删除知识库', 'delete-base')),
      ...(grantsAllowed ? [panel('文档访问授权', list(grants, grant => {
        const member = roster.get(grant.accountId);
        return item(member?.displayName ?? grant.accountId, member?.state === 'suspended' ? '成员已停用' : '已授权',
          action('撤销访问', 'remove-grant', grant.accountId));
      }, '暂无单独授权的成员。') + (eligible.length ? form('grant', field('成员', select('memberId',
        eligible.map(member => [member.id, member.displayName + ' · ' + member.email]), undefined, 'required')), '授予访问') : ''))] : [])) : ''));
  if (!ctx.manager) return;
  ctx.submit('add-doc', async data => { await saveKnowledgeDocument(ctx, documents, data); ctx.reload(); });
  ctx.submit('rename-base', async data => {
    await ctx.api(endpoint, { method:'PATCH', body:{name:data.get('name')} });
    ctx.reload();
  });
  ctx.submit('grant', async data => {
    await ctx.api(endpoint + '/grants/' + path(data.get('memberId')), {method:'PUT'});
    ctx.reload();
  });
  ctx.click('remove-grant', async member => {
    if (!await confirmDialog('确认操作', '撤销该成员对「' + base.name + '」的访问？')) return;
    await ctx.api(endpoint + '/grants/' + path(member), {method:'DELETE'});
    ctx.reload();
  });
  ctx.click('delete-document', async doc => {
    if (!await confirmDialog('确认操作', '删除该文档及检索索引？')) return;
    await ctx.api(documents + '/' + path(doc), {method:'DELETE'});
    ctx.reload();
  });
  ctx.click('delete-base', async () => {
    if (!await confirmDialog('确认操作', '删除「' + base.name + '」及其中全部文档？')) return;
    await ctx.api(endpoint, {method:'DELETE'});
    ctx.go(prefix);
  });
}
