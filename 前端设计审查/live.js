import { bindRecordSearch } from './live-record-tools.js';
import { bindStudioAppearance } from './studio-appearance.js';
import { commerceHome, productionSection } from './studio-workflows.js';
import { mountStudioAuth } from './studio-auth.js';
import { agentHome } from './live-agent-home.js';
import { workspaceNavigation } from './live-navigation.js';
import { listenWorkspaceUpdates } from './workspace-updates.js';
import { forgetAdminCredentials } from './admin-data.js';
import { bindAccountMenu } from './live-account-menu.js';
import { requestStudio, workspaceKey } from './studio-session.js';
import { describeError } from './studio-errors.js';
export { describeError } from './studio-errors.js';
import { action, field, h, heading, notice, select } from './live-ui.js';
export * from './live-ui.js';

const main = document.querySelector('#main');
const desktopTestLogin = location.hostname === '127.0.0.1' && location.port === '18261' &&
  new URLSearchParams(location.search).get('desktopTrial') === '1';
const desktopBridge = desktopTestLogin ? window.chrome?.webview : undefined;
if (desktopBridge) {
  const controls = document.querySelector('[data-window-controls]');
  if (controls) {
    document.documentElement.dataset.nativeWindow = 'true';
    controls.hidden = false;
    controls.addEventListener('click', event => {
      const button = event.target.closest('[data-window-command]');
      if (button) desktopBridge.postMessage(button.dataset.windowCommand);
    });
  }
}
bindRecordSearch(main);
document.querySelector('[data-about]').onclick = () => document.querySelector('#studio-about').showModal();
const roleNames = { owner: '所有者', admin: '管理员', member: '成员' };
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
  home: ['电商工作台', commerceHome],
  chat: ['AI 对话', agentHome],
  capabilities: ['能力中心', loadPage(() => import('./live-capability-center.js'), 'capabilityCenter')],
  data: ['资料库', loadPage(() => import('./live-data-center.js'), 'dataCenter')],
  desk: ['生产工作台', loadPage(() => import('./live-home.js'), 'dashboard')],
  create: ['创作台', taskPage('create')],
  library: ['工具库', taskPage('library')],
  skills: ['技能运行', loadPage(() => import('./live-skills.js'), 'skillsPage')],
  'copy-review': ['平台文案校验', loadPage(() => import('./live-copy-review.js'), 'copyReviewPage')],
  'copy-drafts': ['文案草稿', loadPage(() => import('./live-copy-drafts.js'), 'copyDrafts')],
  models: ['模型对话', taskPage('conversation')],
  media: ['图片与视频处理', loadPage(() => import('./live-media.js'), 'mediaPage')],
  rights: ['权利通知', loadPage(() => import('./live-rights.js'), 'rightsPage')],
  assets: ['素材库', workspacePage('assets')],
  psd: ['分层设计', loadPage(() => import('./live-psd.js'), 'psdPage')],
  'image-plans': ['商品组图方案', loadPage(() => import('./image-generation/product-plans.js'), 'productImagePlans')],
  'cloud-assets': ['网盘备份', loadPage(() => import('./live-connectors.js'), 'cloudAssetsPage')],
  feishu: ['飞书消息', loadPage(() => import('./live-connectors.js'), 'feishuPage')],
  tasks: ['任务记录', taskPage('tasks')],
  commerce: ['拼多多运营', loadPage(() => import('./live-operations.js'), 'operationsPage')],
  drafts: ['拼多多草稿', loadPage(() => import('./live-drafts.js'), 'listingDrafts')],
  products: ['商品档案', productPage('products')],
  roi: ['投放收益测算', productPage('roi')],
  schedules: ['定时任务', taskPage('schedules')],
  projects: ['我的项目', workspacePage('projects')],
  team: ['企业邀请', workspacePage('team')],
  resources: ['知识库与记忆', workspacePage('resources')],
  customer: ['客服工作台', loadPage(() => import('./live-customer.js'), 'customerPage')],
  shops: ['店铺运营', taskPage('shops')],
  manager: ['插件能力', taskPage('manager')],
  inbox: ['消息中心', workspacePage('inbox')],
  account: ['账户与积分', workspacePage('account')],
  settings: ['设置与诊断', workspacePage('settings')],
  admin: ['管理员控制台', loadPage(() => import('./studio-admin.js'), 'adminPage')],
};
const updateNavigation = workspaceNavigation(pages);
const updateAccount = bindAccountMenu(error => toast(describeError(error)));
const workspaceAliases = { workbench: 'home', 'home/new': 'chat/new', welcome: 'home', assistant: 'schedules', image: 'create/image', video: 'create/video',
  copy: 'create/copywriting', service: 'customer', ops: 'shops',
  'desk-mainimg': 'create/image/image.main-image', 'desk-skuimg': 'media/images',
  'desk-detailimg': 'media/images', 'desk-retouch': 'media/images',
  'desk-quickfilm': 'create/video/video.from-image', 'desk-direct': 'media/storyboards',
  'desk-promptfilm': 'create/video/video.compose', 'desk-structure': 'create/video/video.reference',
  'desk-replace': 'create/video/video.replace-product', 'desk-speech': 'create/models/model.speech',
  'desk-roi': 'roi', 'desk-cloud': 'shops', 'desk-publish': 'create/operations/operations.publish',
  'desk-products': 'products', 'desk-categories': 'products/categories', 'desk-imports': 'products/transfers',
  'desk-exports': 'products/transfers', 'desk-saved': 'library', 'desk-history': 'tasks' };
let identity = null;
let workspace = null;
let currentRender;
const connectAppearance = bindStudioAppearance(error => toast(describeError(error)));

export function toast(message) {
  const control = document.querySelector('#live');
  control.textContent = message;
  control.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => control.classList.remove('show'), 3600);
}

async function request(url, options = {}) {
  const { auth = true, tenant = true, accountId = identity?.account.id, workspaceId = workspace?.id, ...rest } = options;
  const sentIdentity = auth && accountId === identity?.account.id ? identity : null;
  try {
    return await requestStudio(url, { ...rest, accountId: auth ? accountId : undefined,
      workspaceId: auth && tenant ? workspaceId : undefined });
  } catch (error) {
    if (error.status === 401 && sentIdentity && sentIdentity === identity) {
      setIdentity(null);
      void render();
      if (error.code === 'STUDIO_ACCOUNT_CHANGED') toast(describeError(error));
    }
    throw error;
  }
}

async function getAll(ctx, endpoint) {
  const items = [];
  const delimiter = endpoint.includes('?') ? '&' : '?';
  for (let offset = 0; ; offset += 100) {
    const page = (await ctx.api(endpoint + delimiter + 'limit=100&offset=' + offset)).items;
    items.push(...page);
    if (page.length < 100) return items;
  }
}

function setIdentity(data, selected = workspace?.id ?? sessionStorage.getItem(workspaceKey)) {
  const nextWorkspace = data?.workspaces.find(entry => entry.id === selected) ?? data?.workspaces[0] ?? null;
  if (identity?.account.id !== data?.account.id || workspace?.id !== nextWorkspace?.id) forgetAdminCredentials();
  identity = data;
  workspace = nextWorkspace;
  connectAppearance(workspace?.id, identity?.account.id);
  if (workspace) sessionStorage.setItem(workspaceKey, workspace.id);
  else sessionStorage.removeItem(workspaceKey);
}

function updateHeader(route, ctx) {
  updateNavigation(route, ctx);
  const credit = document.querySelector('[data-shell-credit]');
  const inbox = document.querySelector('[data-shell-inbox]');
  credit.hidden = inbox.hidden = !identity;
  if (identity) {
    const number = credit.querySelector('#topCreditText');
    number.textContent = '…';
    const badge = inbox.querySelector('.badge-dot');
    badge.hidden = true;
    ctx.api('/v1/credits/wallet').then(wallet => {
      if (ctx.active()) number.textContent = wallet.available.toLocaleString('zh-CN');
    }).catch(() => { if (ctx.active()) number.textContent = '查看'; });
    ctx.api('/v1/notifications?limit=1').then(info => {
      if (!ctx.active()) return;
      badge.hidden = !info.unread;
      inbox.setAttribute('aria-label', '消息中心，' + info.unread + ' 条未读');
    }).catch(() => { if (ctx.active()) inbox.setAttribute('aria-label', '打开消息中心'); });
  }
  updateAccount(ctx, roleNames[workspace?.role]);
  document.querySelector('#queueLink').hidden = !identity;
  document.querySelector('#crumb').innerHTML = workspace ? field('工作区', select('workspace',
    identity.workspaces.map(entry => [entry.id, entry.name]), workspace.id, 'id="workspace-selector"')) : '账号访问';
  document.querySelector('#workspace-selector')?.addEventListener('change', async event => {
    setIdentity(identity, event.target.value);
    if (route !== 'home' || location.hash !== '#home') location.hash = 'home';
    else void render();
  });
}

function viewContext(controller, routeArgs, section) {
  const selected = workspace;
  const session = identity;
  const active = () => !controller.signal.aborted;
  const pendingReads = new Map();
  function api(url, options) {
    const scoped = { signal: controller.signal, workspaceId: selected?.id, ...options, accountId: session?.account.id ?? null };
    if (options) {
      if (options.method && options.method !== 'GET') pendingReads.clear();
      return request(url, scoped);
    }
    if (pendingReads.has(url)) return pendingReads.get(url);
    const result = request(url, scoped).finally(() => {
      if (pendingReads.get(url) === result) pendingReads.delete(url);
    });
    pendingReads.set(url, result);
    return result;
  }
  const ctx = {
    args: routeArgs, section, workspaces: session?.workspaces ?? [], workspace: selected, account: session?.account, active, signal: controller.signal,
    navigation: Object.fromEntries(Object.entries(pages).filter(([id]) => id !== 'admin').map(([id,[label]])=>[label,id])),
    manager: selected?.role === 'owner' || selected?.role === 'admin',
    enterprise: selected?.kind === 'enterprise',
    api,
    all: url => getAll(ctx, url),
    html: body => {
      if (!active()) return;
      main.innerHTML = '<div class="live-main">' + body + '</div>';
      if (typeof StudioGlass !== 'undefined') StudioGlass.schedule();
    },
    notify: toast,
    go: to => {
      if (!active()) return;
      if (location.hash === '#' + to) void render();
      else location.hash = to;
    },
    reload: () => { if (active()) void render(); },
    switchWorkspace: id => {
      if (!active()) return;
      if (!session.workspaces.some(entry => entry.id === id)) throw new Error('当前账号无法访问这个工作区。');
      setIdentity(session, id);
      ctx.reload();
    },
    acceptInvitation: data => {
      if (!active()) return;
      setIdentity({ ...session, workspaces: data.workspaces }, data.workspaceId);
      ctx.go('home');
    },
    logout: async () => {
      await ctx.api('/v1/auth/logout', { method: 'POST', tenant: false });
      if (active()) { setIdentity(null); ctx.go('home'); }
    },
    on: (selector, event, handler) => main.querySelectorAll(selector).forEach(node => node.addEventListener(event, async evt => {
      evt.preventDefault();
      if (node.dataset.pending || !active()) return;
      node.dataset.pending = 'true';
      node.setAttribute('aria-busy', 'true');
      const disabled = [...(node.matches('form') ? node.querySelectorAll('button[type=submit],button:not([type])') : node.matches('button') ? [node] : [])].filter(control => !control.disabled);
      disabled.forEach(control => { control.disabled = true; });
      try { await handler(node, evt); }
      catch (error) { if (active() && error.name !== 'AbortError') toast(describeError(error)); }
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

function authPage(ctx) {
  mountStudioAuth(ctx, main, false, session => {
    setIdentity(session);
    ctx.reload();
  }, desktopTestLogin);
}

async function render() {
  currentRender?.abort();
  const controller = new AbortController();
  currentRender = controller;
  const fragment = location.hash.slice(1);
  let target = Object.hasOwn(workspaceAliases, fragment) ? workspaceAliases[fragment] : fragment;
  const [entry, ...tail] = target.split('/');
  const embedded = { customer: 'customer-service', commerce: 'operations', 'copy-review': 'copywriting' };
  if (Object.hasOwn(embedded, entry)) target = ['desk', embedded[entry], ...tail].join('/');
  if (!target) target = 'chat/new';
  if (target === 'desk') target = 'desk/image';
  if (target !== fragment && identity) history.replaceState(history.state, '', '#' + target);
  const [requested, ...args] = target.split('/');
  const route = Object.hasOwn(pages, requested) ? requested : 'home';
  const [label, page] = pages[route];
  const ctx = viewContext(controller, args, productionSection(route, args));
  updateHeader(route, ctx);
  if (!identity || !workspace) { authPage(ctx); return; }
  listenWorkspaceUpdates(ctx, false);
  ctx.html(heading(label) + notice('正在读取工作区…'));
  try { await page(ctx); }
  catch (error) {
    if (error.name === 'AbortError' || !ctx.active()) return;
    ctx.html(heading(label) + '<p class="live-error" role="alert">' + h(describeError(error)) + '</p>' + action('重试', 'retry'));
    ctx.click('retry', ctx.reload);
  }
}

window.addEventListener('hashchange', () => { if (location.hash !== '#main') void render(); });
async function start() {
  const connection = document.querySelector('#connection');
  const callback = new URL(location.href);
  const oauthState = callback.searchParams.get('state');
  const oauthCode = callback.searchParams.get('code');
  const oauthError = callback.searchParams.get('error');
  if (oauthState && (oauthCode || oauthError)) history.replaceState(null,'',location.pathname+'#desk/operations/shops');
  try {
    if (!desktopBridge) await request('/ready', { auth: false });
    connection.textContent = '服务已连接';
    connection.dataset.connected = 'yes';
    try { setIdentity(await request('/v1/auth/me', { auth: false })); }
    catch (error) {
      if (error.status !== 401) throw error;
    }
    if (oauthState && (oauthCode || oauthError)) {
      if (oauthError) toast('平台授权已取消。');
      else if (!workspace) toast('请登录工作区后，从店铺管理重新发起授权。');
      else {
        try { await request('/v1/desk-shops/authorization/complete',{method:'POST',workspaceId:workspace.id,body:{state:oauthState,code:oauthCode}}); toast('淘宝店铺已授权'); }
        catch(error) { toast(describeError(error)); }
      }
    }
  } catch (error) {
    connection.textContent = error.code === 'UNAUTHENTICATED' ? '服务已连接' : '连接异常';
    connection.dataset.connected = error.code === 'UNAUTHENTICATED' ? 'yes' : 'no';
    if (error.code !== 'UNAUTHENTICATED') toast(describeError(error));
  }
  await render();
  if (desktopBridge) requestAnimationFrame(() => requestAnimationFrame(() => desktopBridge.postMessage('view-ready')));
}
void start();
