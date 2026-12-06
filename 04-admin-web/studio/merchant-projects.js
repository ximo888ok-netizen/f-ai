import { confirmDialog } from './live-ui.js';
import { action, date, field, form, grid, h, input, item, link, list, panel, path, select } from './live-ui.js';
import { badge, filterActions, formShortcut, listPage, paging, rowActions, sectionTitle, table } from './merchant-ui.js';
import { mountMerchantMemberPicker } from './merchant-member-picker.js';

const projectName = value => field('项目名称', input('name', 'required maxlength="120" value="' + h(value ?? '') + '"'));

export async function projectsPage(ctx) {
  const [id] = ctx.args;
  if (id) return projectPage(ctx, id);
  const { projectFilter, projectOffset } = ctx.state;
  const page = await listPage(ctx, '/v1/projects', projectOffset, {state:projectFilter});
  const filter = '<form class="merchant-filter" data-form="project-filter">' +
    field('项目状态', select('state', [['all', '全部'], ['active', '进行中'], ['archived', '已归档']], projectFilter)) +
    filterActions('筛选','project-reset',projectFilter !== 'all') + '</form>';
  ctx.html(sectionTitle('项目管理', '创建项目并按成员分配访问权限。',formShortcut('新建项目','project')) +
    panel('项目清单', filter + table('项目清单', ['项目', '状态', '创建时间', '操作'], page.items, project => [
      h(project.name), badge(project.archivedAt ? '已归档' : '进行中'), h(date(project.createdAt)),
      link('管理项目', 'projects/' + path(project.id)),
    ], projectFilter === 'all' ? '还没有项目。创建项目后可以为成员授权。' : '当前状态下没有项目。') + paging(page)) +
    panel('新建项目', form('project', projectName(), '创建项目')));
  ctx.form('project-filter', data => { ctx.state.projectFilter = data.get('state'); ctx.state.projectOffset = 0; ctx.reload(); });
  ctx.click('project-reset', () => { ctx.state.projectFilter = 'all'; ctx.state.projectOffset = 0; ctx.reload(); });
  ctx.click('page', value => { ctx.state.projectOffset = Number(value); ctx.reload(); });
  ctx.form('project', async data => {
    const result = await ctx.api('/v1/projects', { method: 'POST', body: { name: data.get('name') } });
    ctx.go('projects/' + result.id);
  });
}

async function projectPage(ctx, id) {
  const endpoint = '/v1/projects/' + path(id);
  const grantsUrl = endpoint + '/members';
  const [project, grants] = await Promise.all([ctx.api(endpoint), listPage(ctx, grantsUrl, 0)]);
  if (!ctx.active()) return;
  const archived = Boolean(project.archivedAt);
  const access = archived ? '' : form('grant', '<fieldset><legend>授予访问</legend><div data-member-picker></div></fieldset>', '授权');
  ctx.html(sectionTitle(project.name, archived ? '已归档 · ' + date(project.archivedAt) : '创建于 ' + date(project.createdAt),
    link('返回项目清单', 'projects')) + grid(
    panel('项目设置', form('rename', projectName(project.name), '保存名称') +
      rowActions(action(archived ? '恢复项目' : '归档项目', 'archive'))),
    panel('已授权成员', '<div data-project-grants></div>' + access),
  ));
  showProjectGrants(ctx, grantsUrl, grants);
  if (!archived) {
    const root = document.querySelector('#merchantContent [data-form=grant] [data-member-picker]');
    const picker = mountMerchantMemberPicker({ root, ctx, role: 'member', maxSelected: 1,
      async findGranted(members, signal) {
        const query = new URLSearchParams({ limit: members.length });
        for (const member of members) query.append('ids', member.id);
        const { items } = await ctx.api(grantsUrl + '?' + query, { signal });
        return new Set(items.map(member => member.id));
      },
    });
    ctx.form('grant', async () => {
      const [id] = picker.getSelectedIds();
      if (!id) throw new Error('请选择一位项目成员。');
      try {
        await ctx.api(grantsUrl + '/' + path(id), { method: 'PUT' });
      } catch (error) {
        if (error.status === 404) throw new Error('项目或成员已不可授权，请重新读取并核对名单。');
        throw error;
      }
      ctx.complete('项目访问已授予');
    });
  }
  ctx.form('rename', async data => {
    await ctx.api(endpoint, { method: 'PATCH', body: { name: data.get('name') } });
    ctx.complete('项目名称已更新');
  });
  ctx.click('archive', async () => {
    if (!await confirmDialog('确认操作', (archived ? '恢复' : '归档') + '「' + project.name + '」？')) return;
    await ctx.api(endpoint, { method: 'PATCH', body: { state: archived ? 'active' : 'archived' } });
    ctx.complete('项目状态已更新');
  });
}

function showProjectGrants(ctx, endpoint, initialPage) {
  const root = document.querySelector('#merchantContent [data-project-grants]');
  let sequence = 0;
  function render(page) {
    root.innerHTML = list(page.items, member => item(member.displayName, '', badge(member.state) +
      rowActions(action('撤销访问', 'revoke-access', member.id))), '暂无单独授权的成员。') + paging(page, 'grant-page');
    ctx.click('grant-page', async offset => {
      const request = ++sequence;
      const next = await listPage(ctx, endpoint, Number(offset));
      if (ctx.active() && request === sequence) render(next);
    });
    ctx.click('revoke-access', async member => {
      if (!await confirmDialog('确认操作', '撤销该成员对此项目的访问权限？')) return;
      await ctx.api(endpoint + '/' + path(member), { method: 'DELETE' });
      ctx.complete('项目访问已撤销');
    });
  }
  render(initialPage);
}
