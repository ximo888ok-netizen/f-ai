import { workbenchLabels } from './studio-nav-labels.js';
import { h, date, select } from './live-ui.js';
import { tabs, connection } from './admin-data.js';

export const money = (cents) =>
  '¥' + (Number(cents) / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const number = (n) => Number(n).toLocaleString('zh-CN');
export const workspaceRoles = { owner: '企业所有者', admin: '企业管理员', member: '普通成员' };
export const connectionNames = { workspace: '当前工作台服务', remote: '对接自建后端' };
export const tabLink = (id, label = tabs[id]) =>
  '<a class="adm-btn" href="#admin/' + h(id) + '">' + h(label) + '</a>';
export const control = (type, label, id = '', className = '') =>
  '<button class="adm-btn ' +
  h(className) +
  '" type="button" data-admin-action="' +
  h(type) +
  '" data-id="' +
  h(id) +
  '">' +
  h(label) +
  '</button>';
export const badge = (text) => '<span class="adm-pill">' + h(text) + '</span>';
export const empty = (message) => '<p class="adm-muted">' + h(message) + '</p>';
export const actions = (...items) => '<div class="adm-actions-cell">' + items.join('') + '</div>';
export const panel = (name, body, tools = '') =>
  '<section class="adm-panel"><div class="adm-panel-head"><h2 class="adm-panel-title">' +
  h(name) +
  '</h2>' +
  tools +
  '</div>' +
  body +
  '</section>';
export const table = (labels, rows, missing) =>
  rows.length
    ? '<div class="adm-table-wrap"><table class="adm-table"><thead><tr>' +
      labels.map((label) => '<th scope="col">' + h(label) + '</th>').join('') +
      '</tr></thead><tbody>' +
      rows.map((row) => '<tr>' + row.map((cell) => '<td>' + cell + '</td>').join('') + '</tr>').join('') +
      '</tbody></table></div>'
    : empty(missing);
export const toggle = (type, id, enabled, label, disabled = false) =>
  '<button type="button" class="adm-switch" role="switch" aria-label="' +
  h(label) +
  '" aria-checked="' +
  Boolean(enabled) +
  '"' + (disabled ? ' disabled' : '') + ' data-admin-action="' +
  h(type) +
  '" data-id="' +
  h(id) +
  '"><span class="adm-switch-track"></span></button>';
export const subcard = (name, body, buttons) =>
  '<article class="adm-subcard"><div class="adm-subcard-head"><h3>' +
  h(name) +
  '</h3></div>' +
  body +
  buttons +
  '</article>';
export const options = (label, key, values, selected) =>
  '<label>' +
  h(label) +
  ' ' +
  select(
    key,
    [['', '全部'], ...Object.entries(values)],
    selected,
    'class="adm-select" data-filter="' + h(key) + '"'
  ) +
  '</label>';

export function shell(ctx, tab, body, status = '') {
  const mode = connection(ctx).mode;
  return (
    '<div class="admin-shell"><div class="admin-topbar"><div class="admin-topbar-left"><nav class="admin-breadcrumb" aria-label="所在位置"><a href="#settings">' + h(workbenchLabels.settings) + '</a> / ' +
    h(tabs[tab]) +
    '</nav><div class="admin-title-row"><h1>管理员控制台</h1>' +
    badge(connectionNames[mode]) +
    '</div></div><div class="admin-topbar-right">' +
    badge(mode === 'workspace' ? workspaceRoles[ctx.workspace.role] :
      '使用后台管理凭据') +
    '</div></div>' +
    '<nav class="adm-tabs" aria-label="管理模块">' +
    Object.entries(tabs)
      .map(
        ([id, label]) =>
          '<a class="adm-tab' +
          (id === tab ? ' active' : '') +
          '" href="#admin/' +
          id +
          '"' +
          (id === tab ? ' aria-current="page"' : '') +
          '>' +
          label +
          '</a>'
      )
      .join('') +
    '</nav>' +
    '<p class="adm-muted" role="status" data-admin-status>' +
    h(status) +
    '</p>' +
    body +
    '</div>'
  );
}

function chart(trend, native) {
  const label = native ? '发放积分' : '充值收入';
  const amount = item => native ? item.issuedCredits : item.revenueCents;
  const format = native ? number : money;
  const peakRevenue = Math.max(1, ...trend.map(amount));
  const peakUsage = Math.max(1, ...trend.map((x) => x.usage));
  const maxRevenue = native ? Math.max(peakRevenue, peakUsage) : peakRevenue;
  const maxUsage = native ? maxRevenue : peakUsage;
  const bars = trend
    .map((d, i) => {
      const x = 36 + i * 78,
        revenue = (92 * amount(d)) / maxRevenue,
        use = (92 * d.usage) / maxUsage;
      const desc = d.date + ' ' + label + ' ' + format(amount(d)) + '，消耗 ' + number(d.usage) + ' 积分';
      return (
        '<g><title>' +
        h(desc) +
        '</title><rect class="revenue" x="' +
        x +
        '" y="' +
        (124 - revenue) +
        '" width="14" height="' +
        revenue +
        '"/>' +
        '<rect class="usage" x="' +
        (x + 18) +
        '" y="' +
        (124 - use) +
        '" width="14" height="' +
        use +
        '"/><text x="' +
        (x + 15) +
        '" y="147" text-anchor="middle" fill="currentColor">' +
        h(d.date.slice(5)) +
        '</text></g>'
      );
    })
    .join('');
  return (
    '<div class="adm-legend"><span><i class="revenue"></i>' + label + (native ? '' : '（元）') + '</span><span><i class="usage"></i>消耗（积分）</span></div>' +
    '<svg class="adm-trend-svg" viewBox="0 0 560 160" role="img" aria-label="最近七天' + label + '与积分消耗' +
    (native ? '' : '，两组数据分别按最高值缩放') + '">' +
    '<path d="M18 124H548" stroke="currentColor" opacity=".24"/>' +
    bars +
    '</svg>' +
    '<details><summary>查看每日数值</summary>' +
    table(
      ['日期', label, '积分消耗'],
      trend.map((d) => [h(d.date), format(amount(d)), number(d.usage)]),
      '暂无数据'
    ) +
    '</details>'
  );
}
export function overviewView(data) {
  const { totals, trend, audit, native } = data;
  return (
    '<div class="adm-kpi-grid">' +
    [
      [native ? '工作区成员' : '总注册用户', number(totals.users)],
      native ? ['近 7 日消耗积分', number(trend.reduce((sum, day) => sum + Number(day.usage), 0))]
        : ['累计入账金额', money(totals.revenueCents)],
      ['用户流通积分池', number(totals.credits)],
      ['启用模型通道', number(totals.models)]
    ]
      .map(
        ([k, v]) =>
          '<article class="adm-kpi-card"><span class="adm-kpi-head">' +
          k +
          '</span><strong class="adm-kpi-val">' +
          h(v) +
          '</strong></article>'
      )
      .join('') +
    '</div>' +
    panel(native ? '近 7 日积分发放与消耗（UTC）' : '近 7 日充值与消耗', chart(trend, native)) +
    panel(
      '管理审计日志',
      audit.length
        ? '<div class="adm-log-list">' +
            audit
              .map(
                (e) =>
                  '<div class="adm-log-item"><span>' +
                  h(e.actor) +
                  ' · ' +
                  h(e.message) +
                  '</span><time>' +
                  h(date(e.at)) +
                  '</time></div>'
              )
              .join('') +
            '</div>'
        : empty('暂无管理操作记录。'),
      control('refresh', '刷新')
    )
  );
}
