import { h, heading, link } from './live-ui.js';
import { sectionTitle } from './merchant-ui.js';
import { bindStudioAppearance } from './studio-appearance.js';
import { mountStudioAuth } from './studio-auth.js';
import { bindSectionMenu, bindSettingsDrawer, platformMenu } from './studio-menus.js';
import { bindPageActions } from './studio-page-actions.js';
import { requestStudio } from './studio-session.js';
import { customersPage, customerPage } from './platform-customers.js';
import { accountsPage } from './platform-accounts.js';

const main = document.querySelector('#platformContent');
const menu = document.querySelector('.platform-menu');
const tabs = document.querySelector('#platformNav');
const showSections = bindSectionMenu(document.querySelector('#platformPrimary'), tabs, platformMenu);
const drawer = document.querySelector('#platformPrefs');
const closeDrawer = bindSettingsDrawer(drawer);
bindPageActions(main);
const notice = document.querySelector('#platformNotice');
const pageSize = 25;
const errors = {
  PLATFORM_OPERATOR_REQUIRED: '当前账号没有平台操作者权限。',
  PLATFORM_POLICY_CHANGED: '平台管控状态已更新，请重新核对后再提交。',
  STUDIO_ACCOUNT_CHANGED: '浏览器的登录账号已切换，请重新确认平台操作者身份。',
  NOT_FOUND: '找不到这条记录。',
  RATE_LIMITED: '请求过于频繁，请稍后重试。',
};
let accountId;
let appearanceWorkspaceId;
let currentRender;
let previousRoute;
let directoryRoute = 'customers';
let noticeTimeout;
const connectAppearance = bindStudioAppearance(error => notify(errorMessage(error, '暂无法保存工作台外观。')));

function notify(message = '') {
  clearTimeout(noticeTimeout);
  notice.textContent = message;
  notice.classList.toggle('show', Boolean(message));
  if (message) noticeTimeout = setTimeout(notify, 5000);
}

function resetSession() {
  hideMenu();
  accountId = undefined;
  appearanceWorkspaceId = undefined;
  connectAppearance(null);
  previousRoute = undefined;
  directoryRoute = 'customers';
  notify();
}

function rememberAccount({ account, workspaces }) {
  accountId = account.id;
  const owned = workspaces.filter(workspace => workspace.role === 'owner');
  appearanceWorkspaceId = (owned.find(workspace => workspace.kind === 'personal') ?? owned[0])?.id;
}

function errorMessage(error, fallback = '平台数据暂时无法读取，请重试。') {
  return (errors[error.code] ?? fallback) + (error.requestId ? '（请求 ' + error.requestId + '）' : '');
}

function accountChanged(error) {
  if (error.code !== 'STUDIO_ACCOUNT_CHANGED') return false;
  history.replaceState(null, '', location.pathname + location.search);
  resetSession();
  notify(errorMessage(error));
  return true;
}

function hideMenu() {
  menu.hidden = tabs.hidden = true;
  for (const node of drawer.querySelectorAll('[data-authorized]')) node.hidden = true;
  document.querySelector('#platformOperator').textContent = '';
}

function updateMenu(account, page) {
  document.querySelector('#platformOperator').textContent = account.displayName;
  for (const node of drawer.querySelectorAll('[data-authorized]')) node.hidden = false;
  menu.hidden = false;
  showSections(page);
}

function show(content) {
  main.innerHTML = content;
  globalThis.StudioGlass?.schedule();
}

function context(signal, route, search, operator) {
  const value = Number(search.get('offset'));
  const offset = Number.isSafeInteger(value) && value >= 0 && value <= 1000000 ? value : 0;
  const api = (endpoint, options) => requestStudio('/v1/platform' + endpoint, { ...options, accountId: operator.id, signal });
  const go = (params = new URLSearchParams()) => {
    const hash = '#' + route + (params.size ? '?' + params : '');
    if (hash === location.hash) void render({ focusHeading: true });
    else location.hash = hash;
  };
  return {
    api, signal, main, route, search, directoryRoute, pageSize, offset, notify, errorMessage,
    html: content => { if (!signal.aborted) show(content); },
    go,
    filters(form) {
      const pairs = [...new FormData(form)].map(([key, value]) => [key, value.trim()]).filter(([, value]) => value);
      go(new URLSearchParams(pairs));
    },
    paging({ items, hasMore }) {
      const page = (title, value) => {
        const params = new URLSearchParams(search);
        params.delete('offset');
        if (value) params.set('offset', value);
        return link(title, route + (params.size ? '?' + params : ''));
      };
      if (!offset && !hasMore) return '';
      return '<nav class="merchant-page-nav" aria-label="结果分页">' +
        (offset ? page('上一页', Math.max(0, offset - pageSize)) : '') +
        (hasMore ? page('下一页', offset + pageSize) : '') +
        (items.length ? '<small>第 ' + (offset + 1) + '–' + (offset + items.length) + ' 条</small>' : '') + '</nav>';
    },
    accessLost(error) {
      if (signal.aborted) return true;
      if (![401, 403].includes(error.status)) return false;
      accountChanged(error);
      void render();
      return true;
    },
  };
}

async function overviewPage(ctx) {
  const data = await ctx.api('/overview');
  const metrics = [['客户工作区', 'workspaces', 'customers'], ['平台账号', 'accounts', 'accounts'], ['企业工作区', 'enterprises'],
    ['个人工作区', 'personal'], ['代理工作区', 'agents'], ['独立库工作区', 'dedicated']];
  ctx.html(sectionTitle('平台总览', '查看平台账号、客户工作区和独立数据库的分布。',
    '<a class="primary" href="#customers">查看客户目录</a>') +
    '<dl class="platform-metrics" aria-label="平台统计">' + metrics.map(([name, key, route]) =>
      '<div class="card"><dt>' + (route ? '<a href="#' + route + '">' + h(name) + '</a>' : h(name)) +
      '</dt><dd>' + h(data[key]) + '</dd></div>').join('') + '</dl>');
}

function login(signal) {
  mountStudioAuth({ signal, api: requestStudio, html(content) {
    show(content);
    const intro = main.querySelector('.entry-intro');
    const artBrand = main.querySelector('.entry-scene-brand');
    if (artBrand) {
      intro.textContent = '使用已授权的平台账号登录';
      artBrand.textContent = '寰球 AI · 平台服务商后台';
      main.querySelector('[data-auth-view="register"]')?.remove();
    }
    const art = main.querySelector('.entry-art');
    if (art) {
      art.setAttribute('aria-label', '平台服务商后台');
      art.querySelector('.entry-caption p').textContent = '平台服务商后台';
      art.querySelector('.entry-art-note').textContent = '仅供已授权的平台操作者使用';
    }
  } }, main, false, session => { rememberAccount(session); void render(); });
}

async function render({ focusHeading = false } = {}) {
  closeDrawer();
  currentRender?.abort();
  currentRender = new AbortController();
  const { signal } = currentRender;
  const [hashRoute, rawSearch] = location.hash.slice(1).split('?');
  const search = new URLSearchParams(rawSearch);
  const [page, workspaceId, section] = hashRoute.split('/');
  const route = page === 'customers' ? hashRoute : page === 'accounts' ? 'accounts' : 'overview';
  const requestedLocation = location.hash;
  const moveFocus = focusHeading || (previousRoute !== undefined && previousRoute !== requestedLocation);
  main.setAttribute('aria-busy', 'true');
  show('<p role="status">正在读取平台数据…</p>');
  let authorized = false;
  try {
    if (!accountId) {
      const session = await requestStudio('/v1/auth/me', { signal });
      if (signal.aborted) return;
      rememberAccount(session);
    }
    const { account } = await requestStudio('/v1/platform/context', { accountId, signal });
    if (signal.aborted) return;
    authorized = true;
    connectAppearance(appearanceWorkspaceId, account.id);
    updateMenu(account, page === 'customers' ? 'customers' : route);
    const ctx = context(signal, route, search, account);
    if (route === 'overview') await overviewPage(ctx);
    else if (route === 'accounts') await accountsPage(ctx);
    else if (workspaceId) await customerPage(ctx, workspaceId, section);
    else {
      directoryRoute = 'customers' + (search.size ? '?' + search : '');
      await customersPage(ctx);
    }
  } catch (error) {
    if (signal.aborted) return;
    if (accountChanged(error)) { void render(); return; }
    if (error.status === 401) {
      resetSession();
      login(signal);
      return;
    }
    if (error.status === 403 && (!authorized || error.code === 'PLATFORM_OPERATOR_REQUIRED')) {
      hideMenu();
      connectAppearance(null);
      show(sectionTitle('当前账号没有平台权限', '请切换至已授权的平台操作者账号。',
        '<button class="primary" type="button" data-sign-out>切换账号</button>'));
      return;
    }
    if (!authorized) hideMenu();
    show(heading(error.status === 404 ? '记录不可用' : '读取失败') +
      '<p class="live-error" role="alert">' + h(errorMessage(error)) + '</p><div class="platform-tools">' +
      '<button class="smallbtn" type="button" data-retry>重新读取</button>' +
      (workspaceId && authorized ? link('返回客户目录', directoryRoute) : '') + '</div>');
  } finally {
    if (!signal.aborted) {
      previousRoute = requestedLocation;
      main.removeAttribute('aria-busy');
      if (moveFocus) {
        window.scrollTo({ top: 0, behavior: 'instant' });
        const title = main.querySelector('h1');
        if (title) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
      }
    }
  }
}

document.addEventListener('click', async event => {
  const retry = event.target.closest('[data-retry]');
  if (retry && main.contains(retry)) void render({ focusHeading: true });
  const signOut = event.target.closest('[data-sign-out]');
  if (!signOut || signOut.disabled || !accountId) return;
  signOut.disabled = true;
  try {
    await requestStudio('/v1/auth/logout', { method: 'POST', accountId });
    history.replaceState(null, '', location.pathname + location.search);
    resetSession();
    void render();
  } catch (error) {
    if (accountChanged(error) || error.status === 401) void render();
    else notify(errorMessage(error, '退出登录失败，请重试。'));
  } finally {
    signOut.disabled = false;
  }
});

document.querySelector('.skip').addEventListener('click', event => { event.preventDefault(); main.focus(); });
window.addEventListener('hashchange', render);
void render();
