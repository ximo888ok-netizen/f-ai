import { merchantLabels } from './studio-nav-labels.js';
import { action, field, form, h, input, link, list, notice, panel, path, select } from './live-ui.js';
import { availableGuidance, guidanceStatus } from './library-collections.js';
import { libraryDefinition, libraryFields, libraryKinds } from './library-forms.js';
import { badge, filterActions, rowActions, sectionTitle, table } from './merchant-ui.js';

const root = '/v1/library';
const kinds = Object.entries(libraryKinds);
const entryRoute = id => 'library/' + path(id);
const entryPath = id => root + '/' + path(id);

export async function libraryPage(ctx) {
  const [id, kind] = ctx.args;
  const entries = await ctx.all(root);
  const usable = new Set(availableGuidance(entries).map(entry => entry.id));
  if (id === 'new') {
    if (!Object.hasOwn(libraryKinds, kind)) throw new Error('请选择专家、专家团或技能。');
    return editEntry(ctx, entries, {kind, relatedIds:[]}, usable);
  }
  if (id) {
    const entry = entries.find(row => row.id === id);
    if (!entry) throw new Error('当前工作区无法访问该定义。');
    return editEntry(ctx, entries, entry, usable);
  }
  const query = ctx.state.libraryFilters ?? {q:'',kind:'',state:''};
  const applied = Boolean(query.q || query.kind || query.state);
  const rows = entries.filter(entry => (!query.kind || entry.kind === query.kind) &&
    (!query.state || guidanceStatus(entry, usable.has(entry.id)) === query.state) &&
    (!query.q || (entry.name + ' ' + entry.description).toLocaleLowerCase().includes(query.q.toLocaleLowerCase())));
  const filters = '<form class="merchant-filter" data-form="library-filter">' +
    field('搜索名称或说明', input('q', 'type="search" maxlength="100" value="' + h(query.q) + '"')) +
    field('类型', select('kind', [['','全部类型'], ...kinds], query.kind)) +
    field('可用状态', select('state', [['','全部状态'], ...['已启用','已停用','关联条目已停用'].map(state => [state,state])], query.state)) +
    filterActions('筛选','library-reset',applied) + '</form>';
  ctx.html(sectionTitle(merchantLabels.library, '启用的定义可在企业工作台中引用。', rowActions(...kinds.map(([type,label]) =>
    link('新建' + label, 'library/new/' + type)))) +
    panel('企业能力清单', filters + table('企业能力清单', ['名称','类型','来源','可用状态','操作'], rows, entry => [
      h(entry.name), h(libraryKinds[entry.kind]), entry.builtin ? '系统内置' : '企业自建', badge(guidanceStatus(entry, usable.has(entry.id))), link('管理', entryRoute(entry.id)),
    ], applied ? '没有符合筛选条件的专家、专家团或技能。' : '企业能力清单为空。')));
  ctx.form('library-filter', data => {
    ctx.state.libraryFilters = {q:data.get('q').trim(),kind:data.get('kind'),state:data.get('state')};
    ctx.reload();
  });
  ctx.click('library-reset', () => { ctx.state.libraryFilters = {}; ctx.reload(); });
}

function editEntry(ctx, entries, entry, usable) {
  const fresh = !entry.id;
  const title = fresh ? '新建' + libraryKinds[entry.kind] : entry.name;
  const related = entries.filter(other => other.kind === (entry.kind === 'team' ? 'expert' : 'skill'));
  const details = fresh ? '' : panel('使用状态', badge(guidanceStatus(entry, usable.has(entry.id))) + notice(entry.instructions) +
    (entry.relatedIds.length ? list(related.filter(other => entry.relatedIds.includes(other.id)),
      other => link(other.name, entryRoute(other.id))) : '') +
    rowActions(action(entry.enabled ? '停用' : '启用', 'library-state')));
  ctx.html(sectionTitle(title, fresh ? '' : libraryKinds[entry.kind] + ' · ' + (entry.builtin ? '系统内置' : '企业自建'),
    link('返回企业能力清单', 'library')) + details +
    (entry.builtin ? '' : panel('定义设置', form('definition', libraryFields(entry, related), fresh ? '创建' : '保存修改'))));
  if (!entry.builtin) ctx.form('definition', async data => {
    const body = libraryDefinition(data);
    const saved = await ctx.api(fresh ? root : entryPath(entry.id), fresh ? {method:'POST',body:{kind:entry.kind,...body}}
      : {method:'PUT',body:{...body,revision:entry.revision}});
    if (fresh) ctx.go(entryRoute(saved.id));
    else ctx.complete('定义已更新');
  });
  if (!fresh) ctx.click('library-state', async () => {
    if (entry.enabled && !confirm('停用「' + entry.name + '」？引用它的专家和专家团也将暂停使用。')) return;
    await ctx.api(entryPath(entry.id) + '/state', {method:'PUT',body:{enabled:!entry.enabled}});
    ctx.complete(entry.enabled ? '已停用' : '已启用');
  });
}
