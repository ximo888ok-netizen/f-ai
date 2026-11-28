import { cardTitle } from './live-task-fields.js';
import { action, date, field, h, input, link, notice, panel, select } from './live-ui.js';
import { filterActions, listPage, paging, sectionTitle, table } from './merchant-ui.js';
import { describeError } from './studio-errors.js';

const states = { pending: '待派发', submitted: '已派发', failed: '派发失败', cancelled: '已取消' };
const tones = { pending: 'progress', submitted: 'success', failed: 'error' };
const dispatchErrors = {
  CREDIT_LIMIT_EXCEEDED: '成员任务额度不足', MEMBERSHIP_REVOKED: '成员资格已撤销',
  PROJECT_ARCHIVED: '关联项目已归档', SHOP_PERMISSION_DENIED: '店铺授权缺少所需权限',
};

function filtersForm(filters) {
  return '<form class="merchant-filter" data-form="schedules-filter">' +
    field('成员姓名或编号', input('member', 'type="search" maxlength="100" value="' + h(filters.member) + '"')) +
    field('派发状态', select('state', [['', '全部状态'], ...Object.entries(states)], filters.state)) +
    filterActions('筛选', 'schedules-reset', Object.values(filters).some(Boolean)) + '</form>';
}

function scheduleCells(item) {
  const error = item.errorCode ? describeError({ code: item.errorCode, message: dispatchErrors[item.errorCode] ?? '派发未完成' }) : '';
  return [
    '<strong>' + h(cardTitle({ name: item.capabilityName })) + '</strong>' +
      '<details><summary>计划编号</summary><code>' + h(item.id) + '</code></details>',
    h(item.memberName),
    h(date(item.runAt)),
    h(item.modelId ?? '—'),
    '<span class="tag" data-tone="' + (tones[item.state] ?? 'neutral') + '">' + h(states[item.state]) + '</span>' +
      (error ? notice(error) : '') + (item.state !== 'pending' ? notice('更新于 ' + date(item.updatedAt)) : ''),
    item.taskId ? link('查看任务与积分', 'activity/' + item.taskId) : '—',
  ];
}

export async function schedulesPage(ctx) {
  const linkedState = Object.hasOwn(states, ctx.args[0]) ? ctx.args[0] : null;
  const filters = linkedState ? { state: linkedState } : ctx.state.scheduleFilters ?? {};
  const offset = ctx.state.schedulePage?.linkedState === linkedState ? ctx.state.schedulePage.offset : 0;
  const page = await listPage(ctx, '/v1/merchant/schedules', offset, filters);
  const records = table('企业定时任务明细', ['计划', '成员', '计划运行时间', '模型', '派发状态', '关联任务'],
    page.items, scheduleCells, '当前条件下没有定时任务。');
  ctx.html(sectionTitle('定时任务', '待派发计划不冻结积分。派发后可打开关联任务查看积分流水。', action('刷新', 'refresh-schedules')) +
    panel('执行计划', filtersForm(filters) + records + paging(page, 'schedules-page')));
  ctx.form('schedules-filter', data => {
    ctx.state.scheduleFilters = { member: String(data.get('member')).trim(), state: data.get('state') };
    ctx.state.schedulePage = null;
    ctx.go('schedules');
  });
  ctx.click('schedules-reset', () => { ctx.state.scheduleFilters = {}; ctx.state.schedulePage = null; ctx.go('schedules'); });
  ctx.click('schedules-page', value => { ctx.state.schedulePage = { linkedState, offset: Number(value) }; ctx.reload(); });
  ctx.click('refresh-schedules', () => ctx.reload());
}
