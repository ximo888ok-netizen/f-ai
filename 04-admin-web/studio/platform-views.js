import { h, link } from './live-ui.js';
import { sectionTitle } from './merchant-ui.js';
import { requestStudio } from './studio-session.js';
import { customersPage, customerPage } from './platform-customers.js';
import { accountsPage } from './platform-accounts.js';

const pageSize = 25;
const errors = {
  PLATFORM_OPERATOR_REQUIRED: '当前账号没有平台操作者权限。',
  PLATFORM_POLICY_CHANGED: '平台管控状态已更新，请重新核对后再提交。',
  STUDIO_ACCOUNT_CHANGED: '浏览器的登录账号已切换，请重新确认平台操作者身份。',
  NOT_FOUND: '找不到这条记录。',
  RATE_LIMITED: '请求过于频繁，请稍后重试。',
};

export function platformErrorMessage(error, fallback = '平台数据暂时无法读取，请重试。') {
  return (errors[error.code] ?? fallback) + (error.requestId ? '（请求 ' + error.requestId + '）' : '');
}

export function platformLocation(fragment) {
  const [path, rawSearch] = fragment.split('?');
  const [requested, workspaceId, section] = path.split('/');
  const page = ['customers','accounts'].includes(requested) ? requested : 'overview';
  const route = page === 'customers' ? path : page;
  const search = new URLSearchParams(rawSearch);
  const directoryRoute = page === 'customers' && !workspaceId ? route + (search.size ? '?' + search : '') : null;
  return {page,route,search,workspaceId,section,directoryRoute};
}

async function overviewPage(ctx) {
  const [data, commerce] = await Promise.all([ctx.api('/overview'),
    ctx.api('/commerce-summary').then(value=>({value}),error=>({error}))]);
  const metrics = [['客户工作区', 'workspaces', 'customers'], ['平台账号', 'accounts', 'accounts'], ['企业工作区', 'enterprises'],
    ['个人工作区', 'personal'], ['代理工作区', 'agents'], ['独立库工作区', 'dedicated']];
  const commerceRes = commerce.value;
  const commerceHeading = '<section class="platform-commerce"><h2>三平台店铺与 AI 运营总览</h2>';
  let commerceHtml = commerceHeading+'<p class="live-error" role="status">'+
    h(platformErrorMessage(commerce.error??{},'经营统计暂时无法读取。'))+'</p></section>';
  if (commerceRes) {
    const p = commerceRes.shopsByPlatform || {};
    const cMetrics = [
      ['已接入店铺', commerceRes.shopsTotal ?? 0],
      ['已登录店铺', commerceRes.loggedInShops ?? 0],
      ['拼多多 / 抖店 / 千牛', `${p.pdd ?? 0} / ${p.douyin ?? 0} / ${p.qianniu ?? 0}`],
      ['待人工接管', commerceRes.activeHandoffs ?? 0],
      ['未回复评价', commerceRes.unrepliedReviews ?? 0],
      ['待邀评 / 活动报名', `${commerceRes.pendingInvites ?? 0} / ${commerceRes.enrollCount ?? 0}`],
    ];
    commerceHtml = commerceHeading+'<p class="live-muted">'+h(commerceRes.unavailableWorkspaces ?
      `另有 ${commerceRes.unavailableWorkspaces} 个独立库工作区暂不可读。` : '汇总拼多多、抖店、千牛的接入、客服与运营指标。') +'</p>'+
      '<dl class="platform-metrics" aria-label="三平台经营统计">' + cMetrics.map(([k, v]) =>
        '<div class="card"><dt>' + h(k) + '</dt><dd>' + h(v) + '</dd></div>').join('') + '</dl></section>';
  }
  ctx.html(sectionTitle('平台总览', '查看平台账号、客户工作区和独立数据库的分布。',
    '<a class="primary" href="' + ctx.href('customers') + '">查看客户目录</a>') +
    '<dl class="platform-metrics" aria-label="平台统计">' + metrics.map(([name, key, route]) =>
      '<div class="card"><dt>' + (route ? '<a href="' + ctx.href(route) + '">' + h(name) + '</a>' : h(name)) +
      '</dt><dd>' + h(data[key]) + '</dd></div>').join('') + '</dl>' + commerceHtml);
}

export async function mountPlatformPage({target, signal, main, accountId, directoryRoute, navigate, html, notify, accessLost, prefix = ''}) {
  const {route, search, page, workspaceId, section} = target;
  const value = Number(search.get('offset'));
  const offset = Number.isSafeInteger(value) && value >= 0 && value <= 1000000 ? value : 0;
  const href = destination => '#' + h(prefix + destination);
  const toLink = (title, destination) => link(title, prefix + destination);
  const go = (params = new URLSearchParams()) => navigate(route + (params.size ? '?' + params : ''));
  const ctx = {
    signal, main, route, search, directoryRoute, pageSize, offset, notify, href, link: toLink, go, accessLost,
    errorMessage: platformErrorMessage,
    api: (endpoint, options) => requestStudio('/v1/platform' + endpoint, { ...options, accountId, signal }),
    html: content => { if (!signal.aborted) html(content); },
    filters(form) {
      const pairs = [...new FormData(form)].map(([key, value]) => [key, value.trim()]).filter(([, value]) => value);
      go(new URLSearchParams(pairs));
    },
    paging({items, hasMore}) {
      const pageLink = (title, next) => {
        const params = new URLSearchParams(search);
        params.delete('offset');
        if (next) params.set('offset', next);
        return toLink(title, route + (params.size ? '?' + params : ''));
      };
      if (!offset && !hasMore) return '';
      return '<nav class="merchant-page-nav" aria-label="结果分页">' +
        (offset ? pageLink('上一页', Math.max(0, offset - pageSize)) : '') +
        (hasMore ? pageLink('下一页', offset + pageSize) : '') +
        (items.length ? '<small>第 ' + (offset + 1) + '–' + (offset + items.length) + ' 条</small>' : '') + '</nav>';
    },
  };
  if (page === 'overview') return overviewPage(ctx);
  if (page === 'accounts') return accountsPage(ctx);
  return workspaceId ? customerPage(ctx, workspaceId, section) : customersPage(ctx);
}
