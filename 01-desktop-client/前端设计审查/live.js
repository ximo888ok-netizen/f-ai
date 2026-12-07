import { bindPageActions } from './studio-page-actions.js';
import { bindRecordSearch } from './live-record-tools.js';
import { bindStudioAppearance } from './studio-appearance.js';
import { productionSection, workbenchRoute } from './studio-sections.js';
import { announceDesktopReady, desktopBridge, desktopTestLogin } from './studio-desktop.js';
import { workspaceNavigation } from './live-navigation.js';
import { listenWorkspaceUpdates } from './workspace-updates.js';
import { forgetAdminCredentials } from './admin-data.js';
import { bindWorkbenchHeader } from './live-header.js';
import { workbenchLabels } from './studio-nav-labels.js';
import { bindStudioNotifications } from './studio-notifications.js';
import { bindSessionDrafts } from './studio-drafts.js';
import { bindStudioConnection } from './studio-connection.js';
import { requestStudio, workspaceKey } from './studio-session.js';
import { getAll, scopedStudioApi } from './live-api.js';
import { describeError } from './studio-errors.js';
export { describeError } from './studio-errors.js';
import { action, confirmDialog, h, heading, notice } from './live-ui.js';
export * from './live-ui.js';

const main = document.querySelector('#main');
bindRecordSearch(main);
bindPageActions(main);
for (const opener of document.querySelectorAll('[data-about]')) {
  opener.onclick = () => document.querySelector('#studio-about').showModal();
}
const loadPage = (read, name) => async ctx => {
  const module = await read();
  if (ctx.active()) await module[name](ctx);
};
const taskPage = name => async ctx => {
  const {taskPages} = await import('./live-tasks.js');
  if (ctx.active()) await taskPages[name](ctx);
};
const workspacePage = name => async ctx => {
  const {workspacePages} = await import('./live-workspace.js');
  if (ctx.active()) await workspacePages[name](ctx);
};
const productPage = name => async ctx => {
  const {productPages} = await import('./live-products.js');
  if (ctx.active()) await productPages[name](ctx);
};
const pages = {
  home: [workbenchLabels.home, loadPage(() => import('./studio-workflows.js'), 'commerceHome')],
  chat: [workbenchLabels.chat, loadPage(() => import('./live-agent-home.js'), 'agentHome')],
  capabilities: [workbenchLabels.capabilities, loadPage(() => import('./live-capability-center.js'), 'capabilityCenter')],
  desk: ['生产工作台', loadPage(() => import('./live-home.js'), 'dashboard')],
  create: ['创作台', taskPage('create')],
  library: [workbenchLabels.aiAssets, taskPage('library')],
  skills: ['技能运行', loadPage(() => import('./live-skills.js'), 'skillsPage')],
  'copy-review': ['平台文案校验', loadPage(() => import('./live-copy-review.js'), 'copyReviewPage')],
  'copy-drafts': ['文案草稿', loadPage(() => import('./live-copy-drafts.js'), 'copyDrafts')],
  models: ['模型对话', taskPage('conversation')],
  media: ['图片与视频处理', loadPage(() => import('./live-media.js'), 'mediaPage')],
  rights: ['权利通知', loadPage(() => import('./live-rights.js'), 'rightsPage')],
  assets: ['工作区素材', workspacePage('assets')],
  psd: ['分层设计', loadPage(() => import('./live-psd.js'), 'psdPage')],
  'image-plans': ['商品组图方案', loadPage(() => import('./image-generation/product-plans.js'), 'productImagePlans')],
  'cloud-assets': ['网盘备份', loadPage(() => import('./live-connectors.js'), 'cloudAssetsPage')],
  feishu: ['飞书消息', loadPage(() => import('./live-connectors.js'), 'feishuPage')],
  tasks: [workbenchLabels.tasks, taskPage('tasks')],
  commerce: [workbenchLabels.commerce, loadPage(() => import('./live-operations.js'), 'operationsPage')],
  drafts: [workbenchLabels.drafts, loadPage(() => import('./live-drafts.js'), 'listingDrafts')],
  products: ['商品档案', productPage('products')],
  roi: ['投放收益测算', productPage('roi')],
  schedules: ['定时任务', taskPage('schedules')],
  inspirations: ['灵感', loadPage(() => import('./live-inspirations.js'), 'inspirationsPage')],
  projects: ['我的项目', workspacePage('projects')],
  team: [workbenchLabels.team, workspacePage('team')],
  resources: [workbenchLabels.resources, workspacePage('resources')],
  customer: [workbenchLabels.customer, loadPage(() => import('./live-customer.js'), 'customerPage')],
  shops: ['店铺运营', taskPage('shops')],
  manager: [workbenchLabels.manager, taskPage('manager')],
  inbox: ['消息中心', workspacePage('inbox')],
  account: [workbenchLabels.account, workspacePage('account')],
  settings: [workbenchLabels.settings, workspacePage('settings')],
  admin: ['管理员控制台', loadPage(() => import('./studio-admin.js'), 'adminPage')],
};
const updateHeader = bindWorkbenchHeader(workspaceNavigation(pages), switchWorkspaceFromHeader, showError);
let identity = null;
let workspace = null;
let currentRender;
const connectAppearance = bindStudioAppearance(showError);
const notifications = bindStudioNotifications(document.querySelector('#live'));
const drafts = bindSessionDrafts(main);
const expiry = document.querySelector('#studio-session-expired');
const storedAccountKey = workspaceKey + '.account';
let bootstrapped = false;
let expired = false;
let retryRoute = false;
let renderedHash;
const connection = bindStudioConnection(
  signal => requestStudio('/ready', { signal }), async () => {
    if (!bootstrapped) return bootstrap();
    if (retryRoute && !expired) void render();
  }, (state, error) => {
    const status = main.querySelector('[data-connection-message]');
    main.querySelector('[data-connect]')?.toggleAttribute('hidden', state !== 'offline');
    if (status) status.textContent = state === 'online' || (state === 'retrying' && !bootstrapped) ? '正在读取工作区…' : state === 'retrying'
      ? '网络连接中断，正在重试…' : error?.status ? '服务暂未就绪，请稍后重试。' : '网络连接中断，请检查网络后重试。';
  });
export const toast = (message, level) => notifications.notify(message, level);
function showError(error) { toast(describeError(error), 'error'); }

function expireSession(error) {
  if (expired) return;
  expired = true;
  drafts.capture(identity.account.id, workspace?.id, location.hash);
  currentRender?.abort();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  expiry.querySelector('p').textContent = error.code === 'STUDIO_ACCOUNT_CHANGED'
    ? '浏览器中的登录账号已切换。请重新登录原账号以恢复当前页面的输入。'
    : '请重新登录，继续当前工作。已输入的内容会在原账号登录后恢复。';
  expiry.showModal();
}
expiry.addEventListener('close', () => {
  expired = false;
  setIdentity(null);
  void render();
});

async function request(url, options = {}) {
  const { auth = true, tenant = true, accountId = identity?.account.id, workspaceId = workspace?.id, ...rest } = options;
  const sentIdentity = auth && accountId === identity?.account.id ? identity : null;
  try {
    return await requestStudio(url, { ...rest, accountId: auth ? accountId : undefined,
      workspaceId: auth && tenant ? workspaceId : undefined });
  } catch (error) {
    if (error.code === 'STUDIO_OFFLINE') connection.lost();
    if (error.status === 401 && sentIdentity && sentIdentity === identity) expireSession(error);
    throw error;
  }
}
function setIdentity(data, selected) {
  const priorAccount = sessionStorage.getItem(storedAccountKey);
  const sameAccount = !priorAccount || priorAccount === data?.account.id;
  const previous = sameAccount ? sessionStorage.getItem(workspaceKey) : null;
  const options = data?.workspaces ?? [];
  const find = id => options.find(entry => entry.id === id);
  const next = find(selected) ?? find(previous) ?? find(data?.preferredWorkspaceId) ??
    options.find(entry => entry.kind === 'enterprise') ?? options[0] ?? null;
  if (identity?.account.id !== data?.account.id || workspace?.id !== next?.id) forgetAdminCredentials();
  identity = data;
  workspace = next;
  connectAppearance(workspace?.id, identity?.account.id);
  if (workspace) {
    sessionStorage.setItem(workspaceKey, workspace.id);
    sessionStorage.setItem(storedAccountKey, identity.account.id);
  } else {
    sessionStorage.removeItem(workspaceKey);
    sessionStorage.removeItem(storedAccountKey);
  }
}
async function switchWorkspaceFromHeader(id) {
  const session = identity;
  if (drafts.hasUnsavedChanges() && !(await confirmDialog('切换工作区',
    '当前页面有未保存的输入。继续切换会离开此页，已受理的任务仍在原工作区。',
    '继续切换', '留在当前页', { focusCancel: true }))) return;
  if (session && session === identity && !expired) await switchWorkspace(id);
}

async function switchWorkspace(id, resetRoute = true) {
  const session = identity;
  if (!session?.workspaces.some(entry => entry.id === id)) throw new Error('当前账号无法访问这个工作区。');
  await request('/v1/auth/workspace', { method: 'PUT', tenant: false, body: { workspaceId: id } });
  if (identity !== session || expired) return;
  setIdentity({ ...session, preferredWorkspaceId: id }, id);
  if (resetRoute && location.hash !== '#home') location.hash = 'home';
  else void render();
}

function viewContext(controller, routeArgs, section) {
  const selected = workspace;
  const session = identity;
  const active = () => !controller.signal.aborted;
  const api = scopedStudioApi(request, controller.signal, selected?.id, session?.account.id ?? null);
  const ctx = {
    args: routeArgs, section, workspaces: session?.workspaces ?? [], workspace: selected, account: session?.account, active, signal: controller.signal,
    navigation: Object.fromEntries(Object.entries(pages).filter(([id]) => !['admin','image-plans'].includes(id)).map(([id,[label]])=>[label,id])),
    manager: selected?.role === 'owner' || selected?.role === 'admin',
    desktopGuest: desktopTestLogin && !session,
    openLogin: () => { if (desktopTestLogin && !identity && active()) void openDesktopLogin(ctx).catch(showError); },
    enterprise: selected?.kind === 'enterprise',
    api,
    all: url => getAll(api, url),
    html: body => {
      if (!active()) return;
      main.innerHTML = '<div class="live-main">' + body + '</div>';
      if (typeof StudioGlass !== 'undefined') StudioGlass.schedule();
    },
    preserveInput: drafts.preserveInput,
    trackDraftList: drafts.trackDraftList,
    trackTransientDraft: check => drafts.trackTransientDraft(check, controller.signal),
    notify: (message, level = 'success') => toast(message, level),
    go: to => {
      if (!active()) return;
      if (location.hash === '#' + to) void render();
      else location.hash = to;
    },
    reload: () => { if (active()) void render(); },
    switchWorkspace: id => { if (active()) return switchWorkspace(id, false); },
    acceptInvitation: data => {
      if (!active()) return;
      setIdentity({ ...session, workspaces: data.workspaces }, data.workspaceId);
      ctx.go('home');
    },
    logout: async () => {
      await ctx.api('/v1/auth/logout', { method: 'POST', tenant: false });
      if (active()) { drafts.clear(session.account.id); setIdentity(null); ctx.go('home'); }
    },
    on: (selector, event, handler) => main.querySelectorAll(selector).forEach(node => node.addEventListener(event, async evt => {
      evt.preventDefault();
      if (node.dataset.pending || !active()) return;
      node.dataset.pending = 'true';
      node.setAttribute('aria-busy', 'true');
      const disabled = [...(node.matches('form') ? node.querySelectorAll('button[type=submit],button:not([type])') : node.matches('button') ? [node] : [])].filter(control => !control.disabled);
      disabled.forEach(control => { control.disabled = true; });
      try { await handler(node, evt); }
      catch (error) { if (active() && error.name !== 'AbortError') showError(error); }
      finally {
        delete node.dataset.pending;
        node.removeAttribute('aria-busy');
        disabled.forEach(control => { control.disabled = false; });
      }
    })),
  };
  ctx.submit = (name, fn) => ctx.on('[data-form="' + name + '"]', 'submit', (node, event) => fn(new FormData(node), node, event));
  ctx.click = (name, fn) => ctx.on('[data-' + name + ']', 'click', node => fn(node.getAttribute('data-' + name), node));
  return ctx;
}
async function authPage(ctx) {
  const { mountStudioAuth } = await import('./studio-auth.js');
  if (!ctx.active()) return;
  mountStudioAuth(ctx, main, false, session => {
    setIdentity(session, drafts.workspaceFor(session.account.id, location.hash));
    ctx.reload();
  }, desktopTestLogin);
}

async function openDesktopLogin(ctx) {
  const dialog = document.querySelector('#desktop-login');
  if (dialog.open) return;
  const host = dialog.querySelector('[data-login-content]');
  const controller = new AbortController();
  const signal = AbortSignal.any([ctx.signal, controller.signal]);
  const busy = () => Boolean(host.querySelector('[data-submitting]'));
  dialog.querySelector('[data-dismiss-login]').addEventListener('click', () => {
    if (!busy()) dialog.close();
  }, {signal});
  dialog.addEventListener('cancel', event => { if (busy()) event.preventDefault(); }, {signal});
  dialog.addEventListener('close', () => {
    controller.abort();
    host.replaceChildren();
    if (ctx.active() && !identity && location.hash && location.hash !== '#home') ctx.go('home');
  }, {signal, once:true});
  ctx.signal.addEventListener('abort', () => {
    if (dialog.open) dialog.close();
    host.replaceChildren();
  }, {signal: controller.signal, once:true});
  dialog.showModal();
  const {mountStudioAuth} = await import('./studio-auth.js');
  if (signal.aborted) return;
  const auth = {...ctx, signal, html(markup) {
    const template = document.createElement('template');
    template.innerHTML = markup;
    host.replaceChildren(template.content.querySelector('.entry-form'));
  }};
  mountStudioAuth(auth, host, false, session => {
    setIdentity(session, drafts.workspaceFor(session.account.id, location.hash));
    ctx.reload();
  }, true);
}

async function render() {
  if (expired) return;
  retryRoute = false;
  const routeHash = location.hash;
  if (routeHash !== renderedHash) notifications.clearErrors();
  renderedHash = routeHash;
  currentRender?.abort();
  const controller = new AbortController();
  currentRender = controller;
  const fragment = location.hash.slice(1);
  const target = desktopTestLogin && !fragment ? 'home' : workbenchRoute(fragment);
  if (target !== fragment && identity) history.replaceState(history.state, '', '#' + target);
  const [requested, ...args] = target.split('/');
  const route = Object.hasOwn(pages, requested) ? requested : 'home';
  const [label, page] = pages[route];
  const ctx = viewContext(controller, args, productionSection(route, args));
  updateHeader(route, ctx);
  const signedIn = Boolean(identity && workspace);
  if (signedIn) listenWorkspaceUpdates(ctx, false);
  ctx.html(heading(label) + notice('正在读取工作区…'));
  try {
    if (ctx.desktopGuest) {
      const {desktopGuestHome} = await import('./studio-workflows.js');
      if (!ctx.active()) return;
      desktopGuestHome(ctx);
      if (route !== 'home') await openDesktopLogin(ctx);
    } else if (!signedIn) await authPage(ctx);
    else {
      const started = performance.now();
      await page(ctx);
      if (ctx.active()) {
        performance.measure('studio-route:' + route, { start: started, end: performance.now() });
        const restored = drafts.restore(ctx.account.id, ctx.workspace.id, location.hash);
        if (restored === 'complete') toast('已恢复上次输入', 'success');
        else if (restored) toast('部分输入无法恢复，请检查当前表单。', 'error');
      }
    }
  } catch (error) {
    if (error.name === 'AbortError' || !ctx.active()) return;
    retryRoute = error.code === 'STUDIO_OFFLINE';
    const problem = retryRoute && connection.state === 'retrying' ? '网络连接中断，正在重试…' : describeError(error);
    ctx.html(heading(label) + '<p class="live-error" role="alert"' + (retryRoute ? ' data-connection-message' : '') +
      '>' + h(problem) + '</p>' + action('重试', 'retry'));
    ctx.click('retry', () => retryRoute ? connection.check() : ctx.reload());
  }
}
window.addEventListener('hashchange', () => { if (bootstrapped && location.hash !== '#main') void render(); });
const callback = new URL(location.href).searchParams;
const oauthState = callback.get('state');
const oauthCode = callback.get('code');
const oauthError = callback.get('error');
if (oauthState && (oauthCode || oauthError)) history.replaceState(null, '', location.pathname + '#desk/operations/shops');

async function bootstrap() {
  try { setIdentity(await request('/v1/auth/me', { auth: false })); }
  catch (error) {
    if (error.code === 'STUDIO_OFFLINE') return false;
    if (error.status !== 401) showError(error);
  }
  bootstrapped = true;
  if (oauthState && (oauthCode || oauthError)) {
    if (oauthError) toast('平台授权已取消。');
    else if (!workspace) toast('请登录工作区后，从店铺管理重新发起授权。');
    else {
      try {
        await request('/v1/desk-shops/authorization/complete', { method:'POST', body:{state:oauthState, code:oauthCode} });
        toast('淘宝店铺已授权', 'success');
      } catch (error) { showError(error); }
    }
  }
  void announceDesktopReady(render());
  return true;
}

if (desktopBridge) { connection.online(); void bootstrap(); }
else {
  main.innerHTML = '<div class="live-main">' + heading(workbenchLabels.home) + '<p class="live-muted" role="status" data-connection-message>正在读取工作区…</p>' +
    action('重试连接', 'connect') + '</div>';
  main.querySelector('[data-connect]').onclick = () => { void connection.check(); };
  void connection.check();
}
