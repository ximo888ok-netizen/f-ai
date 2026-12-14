import { bindPageActions } from './studio-page-actions.js';
import { bindRecordSearch } from './live-record-tools.js';
import { bindStudioAppearance } from './studio-appearance.js';
import { productionSection, shopManagementRoute, workbenchRoute, workspaceInvitationToken } from './studio-sections.js?v=20261208';
import { announceDesktopReady, desktopBridge, desktopTestLogin } from './studio-desktop.js';
import { workspaceNavigation } from './live-navigation.js?v=desk-layout-20261209';
import { listenWorkspaceUpdates } from './workspace-updates.js';
import { forgetAdminCredentials } from './admin-data.js';
import { bindWorkbenchHeader } from './live-header.js?v=entry-20261209';
import { workbenchLabels } from './studio-nav-labels.js';
import { bindStudioNotifications } from './studio-notifications.js';
import { bindSessionDrafts } from './studio-drafts.js';
import { bindStudioConnection } from './studio-connection.js';
import { requestStudio, workspaceKey } from './studio-session.js';
import { getAll, scopedStudioApi } from './live-api.js';
import { describeError } from './studio-errors.js';
export { describeError } from './studio-errors.js';
import { action, confirmDialog, h, heading, link, notice } from './live-ui.js';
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
  industry: ['行业工作台', async ctx => (await import('./industry-workbench.js')).industryWorkbench(ctx)],
  home: [workbenchLabels.home, loadPage(() => import('./studio-workflows.js'), 'commerceHome')],
  chat: [workbenchLabels.chat, loadPage(() => import('./live-agent-home.js?v=desk-layout-20261209'), 'agentHome')],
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
  projects: ['我的项目', workspacePage('projects')],
  team: [workbenchLabels.team, workspacePage('team')],
  resources: [workbenchLabels.resources, workspacePage('resources')],
  customer: [workbenchLabels.customer, loadPage(() => import('./live-customer.js'), 'customerPage')],
  manager: [workbenchLabels.manager, taskPage('manager')],
  inbox: ['消息中心', workspacePage('inbox')],
  account: [workbenchLabels.account, workspacePage('account')],
  settings: [workbenchLabels.settings, workspacePage('settings')],
  admin: ['管理员控制台', loadPage(() => import('./studio-admin.js'), 'adminPage')],
};
const updateHeader = bindWorkbenchHeader(workspaceNavigation(pages), switchWorkspaceFromHeader, showError);
let cloudKnowledge = null;
function connectKnowledge(){
  cloudKnowledge?.controller.abort();
  cloudKnowledge=null;
  if(!workspace||!identity)return;
  const current={controller:new AbortController(),at:Date.now()};
  cloudKnowledge=current;
  current.summary=request('/v1/knowledge/summary',{signal:AbortSignal.any([current.controller.signal,AbortSignal.timeout(6000)])}).catch(()=>null);
}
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
  connectKnowledge();
  connectAppearance(workspace?.id, identity?.account.id);
  if (workspace) {
    sessionStorage.setItem(workspaceKey, workspace.id);
    sessionStorage.setItem(storedAccountKey, identity.account.id);
  } else {
    sessionStorage.removeItem(workspaceKey);
    sessionStorage.removeItem(storedAccountKey);
  }
  window.dispatchEvent(new CustomEvent('fai:identity-changed', { detail: identity }));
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
    knowledgeSummary: async ()=>{
      const warmed=cloudKnowledge;
      if(warmed && warmed.summary && Date.now()-warmed.at<3000){
        const once=warmed.summary;
        warmed.summary=null;
        const summary=await once;
        if(summary && warmed===cloudKnowledge && active())return summary;
      }
      return api('/v1/knowledge/summary');
    },
    args: routeArgs, section, workspaces: session?.workspaces ?? [], workspace: selected, account: session?.account, active, signal: controller.signal,
    navigation: Object.fromEntries(Object.entries(pages).filter(([id]) => !['admin','image-plans'].includes(id)).map(([id,[label]])=>[label,id])),
    isSuperAdmin: session?.isSuperAdmin === true,
    manager: selected?.role === 'owner' || selected?.role === 'admin',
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
  const { mountStudioAuth } = await import('./studio-auth.js?v=entry-20261209');
  if (!ctx.active()) return;
  mountStudioAuth(ctx, main, false, session => {
    setIdentity(session, drafts.workspaceFor(session.account.id, location.hash));
    ctx.reload();
  }, desktopTestLogin);
}

const ADMIN_ONLY_ROUTES = new Set(['admin', 'manager', 'team']);
const ADMIN_ONLY_SETTINGS = new Set(['diagnostics', 'security']);
function requiredCloudPlugin(route, args, section) {
  if (section && !['image', 'video'].includes(section)) return section;
  if (route === 'copy-review' || route === 'copy-drafts') return 'copywriting';
  if (route === 'customer') return 'customer-service';
  if (['commerce', 'drafts', 'feishu', 'roi', 'products'].includes(route)) return 'operations';
  if (['skills', 'schedules'].includes(route)) return 'harness';
  return null;
}

async function checkCloudRouteGate(ctx, route, args, section, label, acceptingInvitation) {
  const isAdmin = Boolean(identity?.isSuperAdmin);
  if (isAdmin) return false;
  if ((!acceptingInvitation && ADMIN_ONLY_ROUTES.has(route)) ||
      (route === 'settings' && ADMIN_ONLY_SETTINGS.has(args[0]))) {
    ctx.html(heading(label) +
      '<section class="card live-panel" style="max-width:560px;margin:24px auto;padding:28px">' +
      '<h2 style="margin-top:0">🔒 仅限超级管理员访问</h2>' +
      '<p style="opacity:.8;line-height:1.7">当前登录为个人使用账号，仅拥有创作与知识库使用权限，不包含系统管理、模型密钥配置或后台审计权限。</p>' +
      '<div style="display:flex;gap:10px;margin-top:18px">' +
      '<a class="primary" href="#desk/image" style="text-decoration:none;padding:9px 16px;border-radius:10px">前往图片生成</a>' +
      '<a class="smallbtn" href="#desk/video" style="text-decoration:none;padding:9px 16px;border-radius:10px">前往视频生成</a>' +
      '</div></section>');
    return true;
  }
  if (route === 'desk' && [route, ...args].join('/') === shopManagementRoute) return false;
  const needPlugin = requiredCloudPlugin(route, args, section);
  if (!needPlugin) return false;
  let cat = window.__FAI_CLOUD_CATALOG__;
  if (!cat || cat.account?.id !== identity?.account?.id) {
    cat = await request('/v1/plugins/catalog', { tenant: false }).catch(() => null);
    if (cat) window.__FAI_CLOUD_CATALOG__ = cat;
  }
  if (!ctx.active()) return true;
  if (cat?.isSuperAdmin) return false;
  const plugin = (cat?.plugins || []).find(p => p.id === needPlugin);
  if (plugin && plugin.unlocked) return false;
  const title = plugin?.name || label;
  const desc = plugin?.description || '该模块属于云端扩展商业插件，当前尚未解锁。';
  const price = plugin?.priceLabel || '付费解锁';
  const shops = needPlugin === 'customer-service' && ctx.manager &&
    cat?.plugins?.some(p => p.id === 'operations' && p.unlocked)
    ? link('店铺管理', shopManagementRoute) : '';
  ctx.html(heading(title) +
    '<section class="card live-panel" style="max-width:600px;margin:24px auto;padding:30px">' +
    '<div style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;background:rgba(100,116,139,.16);font-size:12px;margin-bottom:12px">🔒 云端付费插件 · 未解锁（' + h(price) + '）</div>' +
    '<h2 style="margin:0 0 10px">' + h(title) + '</h2>' +
    '<p style="opacity:.82;line-height:1.75;margin:0 0 14px">' + h(desc) + '</p>' +
    '<p style="font-size:12.5px;opacity:.68;line-height:1.7;margin:0 0 20px">个人内测账号默认免费开通「图片生成」与「视频生成」核心创作模块；如需开通本插件，请联系管理员在云端总控台一键为您解锁，解锁后点击下方按钮立即生效。</p>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
    '<button type="button" class="primary" data-refresh-cloud-gate>立即刷新云端开通状态</button>' + shops +
    '<a class="smallbtn" href="#desk/image" style="text-decoration:none;padding:9px 14px;border-radius:10px">图片生成（已开通）</a>' +
    '<a class="smallbtn" href="#desk/video" style="text-decoration:none;padding:9px 14px;border-radius:10px">视频生成（已开通）</a>' +
    '</div></section>');
  ctx.click('refresh-cloud-gate', async () => {
    window.__FAI_CLOUD_CATALOG__ = null;
    const latest = await request('/v1/plugins/catalog', { tenant: false }).catch(() => null);
    if (latest) {
      window.__FAI_CLOUD_CATALOG__ = latest;
      window.dispatchEvent(new CustomEvent('fai:identity-changed', { detail: identity }));
    }
    ctx.reload();
  });
  return true;
}

function emptyWorkspace(ctx) {
  ctx.html(heading('没有可用工作区') + notice('此账号已登录。请向企业管理员索取邀请链接，并使用当前账号打开。') +
    '<div class="live-row">' + action('重新检查工作区', 'workspace-check') + action('退出登录', 'workspace-sign-out') + '</div>');
  ctx.click('workspace-check', async () => {
    const data = await request('/v1/auth/me', { tenant: false });
    if (!ctx.active()) return;
    setIdentity(data);
    if (workspace) ctx.go('home');
    else ctx.notify('此账号暂时仍没有可用工作区。');
  });
  ctx.click('workspace-sign-out', ctx.logout);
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
  const target = workbenchRoute(fragment);
  if (target !== fragment && identity) history.replaceState(history.state, '', '#' + target);
  const [requested, ...args] = target.split('/');
  const route = Object.hasOwn(pages, requested) ? requested : 'home';
  const [label, page] = pages[route];
  const acceptingInvitation = route === 'team' && args.length === 1 && Boolean(workspaceInvitationToken(args[0]));
  const ctx = viewContext(controller, args, productionSection(route, args));
  updateHeader(route, ctx);
  if (identity && workspace) listenWorkspaceUpdates(ctx, false);
  ctx.html(heading(label) + notice('正在读取工作区…'));
  try {
    if (!identity) await authPage(ctx);
    else if (!workspace && !acceptingInvitation) emptyWorkspace(ctx);
    else if (await checkCloudRouteGate(ctx, route, args, ctx.section, label, acceptingInvitation)) {
      return;
    } else {
      const started = performance.now();
      await page(ctx);
      if (ctx.active()) {
        performance.measure('studio-route:' + route, { start: started, end: performance.now() });
        const restored = ctx.workspace && drafts.restore(ctx.account.id, ctx.workspace.id, location.hash);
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
if (oauthState && (oauthCode || oauthError)) history.replaceState(null, '', location.pathname + '#' + shopManagementRoute);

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

/* fai-desktop-legacy-update-link */
// Display a one-time installer link only in desktop shells predating the updater.
if (window.__faiDesktop === true && !/\bFAIStudio\/\d+\./.test(navigator.userAgent)
    && !window.__FAI_CONFIG__?.desktopTrial && !document.getElementById('legacy-desktop-upgrade')) {
  const upgrade = document.createElement('a');
  upgrade.id = 'legacy-desktop-upgrade';
  upgrade.href = '/api/download/windows';
  upgrade.target = '_blank';
  upgrade.rel = 'noopener';
  upgrade.textContent = '更新客户端';
  upgrade.title = '下载新版安装包。首次覆盖安装后，后续更新可以在软件内完成。';
  Object.assign(upgrade.style, {
    position: 'fixed', right: '20px', top: '48px', zIndex: '2147483000',
    background: 'Canvas', color: 'CanvasText', border: '1px solid ButtonBorder',
    borderRadius: '8px', padding: '5px 12px', font: '14px/1.5 system-ui',
    textDecoration: 'none', WebkitAppRegion: 'no-drag'
  });
  document.body.appendChild(upgrade);
}
