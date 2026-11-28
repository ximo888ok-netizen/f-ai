import { date, h, link, panel, path } from './live-ui.js';
import { createBaseForm } from './knowledge-forms.js';
import { categoryDocs, categoryPage, knowledgeDocument } from './live-knowledge-tools.js';
import { manageKnowledgeBase } from './knowledge-management.js';
import { paging, sectionTitle, table } from './merchant-ui.js';

const root = '/v1/knowledge/bases';

export async function knowledgePage(ctx) {
  const [id, documentId, categoryId] = ctx.args;
  if (id) {
    if (!documentId) return manageKnowledgeBase(ctx, id, 'knowledge');
    if (documentId === 'categories') return categoryPage(ctx, id, 'knowledge');
    if (documentId === 'category') return categoryDocs(ctx, id, categoryId, 'knowledge');
    return knowledgeDocument(ctx, id, documentId, 'knowledge');
  }
  const {items} = await ctx.api(root + '?limit=25&offset=' + (ctx.state.knowledgeOffset ?? 0));
  ctx.html(sectionTitle('企业知识库', '成员获得知识库授权后，即可在工作台检索或引用其中的文档。') +
    panel('企业知识库清单', table('企业知识库清单', ['知识库名称','创建时间','操作'], items, base => [
      h(base.name), h(date(base.createdAt)), link('管理知识库', 'knowledge/' + path(base.id)),
    ]) + paging(ctx.state.knowledgeOffset ?? 0, items.length, 25)) +
    panel('新建知识库', createBaseForm()));
  ctx.click('page', offset => { ctx.state.knowledgeOffset = Number(offset); ctx.reload(); });
  ctx.form('new-base', async data => {
    const base = await ctx.api(root, {method:'POST',body:{name:data.get('name')}});
    ctx.go('knowledge/' + path(base.id));
  });
}
