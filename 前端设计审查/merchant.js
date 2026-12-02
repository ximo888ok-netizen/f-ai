import { mountStudioAuth } from './studio-auth.js';
import { studioIcon } from './studio-icons.js';
import { bindNavigationSearch, findNavigation } from './live-nav-search.js';
import { bindStudioAppearance } from './studio-appearance.js';
import { listenWorkspaceUpdates } from './workspace-updates.js';
import { requestStudio, workspaceKey } from './studio-session.js';
import { h, select } from './live-ui.js';
import { membersPage } from './merchant-team.js';
import { projectsPage } from './merchant-projects.js';
import { auditPage, connectionsPage, featuresPage } from './merchant-settings.js';
import { bindFormShortcuts, labelScrollableTables, merchantGroups, merchantIcons, roleNames, sectionTitle, showFormError } from './merchant-ui.js';
import { bindRecordSearch } from './live-record-tools.js';
import { workbenchAreas, workbenchPage, shopsPage } from './merchant-workbench.js';
import { merchantLabels, platformNavItems } from './studio-nav-labels.js';

const main = document.querySelector('#merchantContent');
bindRecordSearch(main);
bindFormShortcuts(main);
const menu = document.querySelector('.merchant-menu');
const nav = document.querySelector('#nav');
const workspaceSelect = document.querySelector('#merchantWorkspace');
const scopeLabel = document.querySelector('#merchantScopeLabel');
const message = document.querySelector('#merchantNotice');
const pageSelect = document.querySelector('#merchantPage');
const pages = {
  overview: [merchantLabels.overview, ctx => import('./merchant-workspace.js').then(m => m.overviewPage(ctx))],
  workbench: [merchantLabels.workbench, workbenchPage],
  activity: [merchantLabels.activity, ctx => import('./merchant-activity.js').then(m => m.activityPage(ctx))],
  schedules: ['定时任务', ctx => import('./merchant-schedules.js').then(m => m.schedulesPage(ctx))],
  models: ['模型管理', ctx => import('./merchant-workspace.js').then(m => m.modelsPage(ctx))],
  credits: [merchantLabels.credits, ctx => import('./merchant-workspace.js').then(m => m.creditsPage(ctx))],
  knowledge: [merchantLabels.knowledge, ctx => import('./merchant-knowledge.js').then(m => m.knowledgePage(ctx))],
  library: [merchantLabels.library, ctx => import('./merchant-library.js').then(m => m.libraryPage(ctx))],
  'copy-review': ['文案校验', ctx => import('./live-copy-review.js').then(m => m.merchantCopyReviewPage(ctx))],
  rights: ['素材权利通知', ctx => import('./live-rights.js').then(m => m.rightsPage(ctx))],
  shops: ['店铺管理', shopsPage],
  products: ['商品档案', ctx => import('./live-products.js').then(m => m.productPages.products(ctx))],
  'draft-reviews': ['商品草稿审核', ctx => import('./merchant-draft-review.js').then(m => m.draftReviewsPage(ctx))],
  commerce: [merchantLabels.commerce, ctx => import('./live-operations.js').then(m => m.operationsPage(ctx))],
  roi: ['投放收益测算', ctx => import('./live-products.js').then(m => m.productPages.roi(ctx))],
  customer: [merchantLabels.customer, ctx => import('./live-customer.js').then(m => m.customerPage(ctx))],
  feishu: ['飞书消息', ctx => import('./live-connectors.js').then(m => m.feishuPage(ctx))],
  feedback: ['意见反馈', ctx => import('./merchant-feedback.js').then(m => m.feedbackPage(ctx))],
  members: [merchantLabels.members, membersPage], projects: ['项目管理', projectsPage], features: [merchantLabels.features, featuresPage],
  connections: ['项目接入', connectionsPage], audit: ['操作记录', auditPage],
};
const platformRoutes = new Map(platformNavItems.map(([route, label, icon]) => ['platform/' + route, {label, icon}]));
let searchContext;
let searchPages = [];
const closeSearch = bindNavigationSearch(nav, {
  current: () => searchContext,
  pages: () => searchPages,
});

// Shared business forms use the same hash routes in both shells. Personal tools open in the workbench.
const customerTools = new Set(workbenchAreas.flatMap(([, , , links]) => links.map(([id]) => id.split('/')[0])));
function workbenchDestination(route) {
  const id = route.split('/')[0];
  return !Object.hasOwn(pages,id) && customerTools.has(id) ? '/#' + route : null;
}

const sharedLinks = new MutationObserver(changes => {
  for (const change of changes) for (const node of change.addedNodes) {
    if (!(node instanceof Element)) continue;
    const links = node.matches('a[href^="#"]') ? [node] : node.querySelectorAll('a[href^="#"]');
    for (const link of links) {
      const destination = workbenchDestination(link.getAttribute('href').slice(1));
      if (destination) link.href = destination;
    }
  }
});
const errors = {
  LIBRARY_CONFLICT: '名称重复、记录已更新或仍有关联，请刷新后核对定义。',
  KNOWLEDGE_CATEGORY_CONFLICT: '分类名称重复或仍有关联文档。',
  FEEDBACK_REPLIED: '已有管理员回复，请刷新查看。',
  CREDIT_LIMIT_CHANGED: '成员额度已被其他管理员修改，请刷新后重新设置。',
  UNAUTHENTICATED: '会话已过期，请重新登录。',
  STUDIO_ACCOUNT_CHANGED: '浏览器登录账号已切换，请核对当前账号后重试。', FORBIDDEN: '当前账号缺少该操作权限。',
  ENTERPRISE_REQUIRED: '请选择有管理权限的企业工作区。', MEMBER_SUSPENDED: '该工作区的成员资格已停用。',
  NOT_FOUND: '当前工作区内找不到该记录。', FEATURE_CHANGED: '功能已被其他管理员更新，刷新后再保存。',
  INVITATION_PENDING: '已有有效邀请，可在邀请记录中重发链接。', INVITATION_USED: '邀请已经被接受。',
  INVITATION_CHANGED: '邀请链接已有更新，请刷新记录。',
  INVITATION_REVOKED: '此邀请已撤回。', ALREADY_MEMBER: '该邮箱已加入本企业。',
  PROJECT_ARCHIVED: '项目已归档，恢复后即可编辑。', CONNECTION_CHANGED: '连接记录有更新，请刷新。',
  CONNECTION_CHECK_REQUIRED: '请先完成一次连接检查。', RATE_LIMITED: '操作过于频繁，请稍后再试。',
};
const canManage = workspace => workspace.kind === 'enterprise' && ['owner', 'admin'].includes(workspace.role);
const freshState = () => ({
  filters: {}, memberOffset: 0, inviteOffset: 0, invitation: null,
  projectOffset: 0, projectFilter: 'all', auditFilters: {}, auditCursor: null,
});
let state = freshState();
let workspaceId = sessionStorage.getItem(workspaceKey);
let currentAccountId;
let platformAccess;
let platformDirectory = 'customers';
let activeRender;
let renderedLocation;
let messageTimer;
const connectAppearance = bindStudioAppearance(error => flash(report(error)));

function flash(text) {
  clearTimeout(messageTimer);
  message.textContent = text;
  message.classList.add('show');
  messageTimer = setTimeout(() => { message.classList.remove('show'); message.textContent = ''; }, 4000);
}

async function request(url, { workspace, accountId, auth = true, ...rest } = {}) {
  try {
    return await requestStudio(url, { ...rest, accountId: auth ? accountId : undefined, workspaceId: workspace });
  } catch (error) {
    if (auth) error.message = errors[error.code] ?? error.message;
    throw error;
  }
}

function report(error) {
  return error.message + (error.requestId ? '（请求 ' + error.requestId + '）' : '');
}

function resetSessionView() {
  connectAppearance(null);
  currentAccountId = undefined;
  platformAccess = undefined;
  platformDirectory = 'customers';
  state = freshState();
  renderedLocation = undefined;
}

function makeContext(controller, workspace, args, account) {
  const { signal } = controller;
  const active = () => !signal.aborted;
  const api = (url, options) => request(url, { signal, workspace: workspace?.id, ...options, accountId: account?.id });
  const reload = () => { if (active()) void render(); };
  const go = route => {
    if (!active()) return;
    const destination = workbenchDestination(route);
    if (destination) { location.assign(destination); return; }
    if (location.hash === '#' + route) reload();
    else location.hash = route;
  };
  function on(selector, event, handler) {
    for (const element of main.querySelectorAll(selector)) element.addEventListener(event, async current => {
      current.preventDefault();
      if (element.dataset.pending || !active()) return;
      element.dataset.pending = 'true';
      element.setAttribute('aria-busy', 'true');
      if (element.matches('form')) element.querySelector('[data-merchant-form-error]')?.remove();
      const controls = element.matches('button') ? [element] : [...element.querySelectorAll('button:not(:disabled)')];
      controls.forEach(control => { control.disabled = true; });
      try {
        await handler(element);
      } catch (error) {
        if (active() && error.name !== 'AbortError') {
          if (error.status === 401 && workspace) reload();
          else if (element.matches('form') && element.isConnected) {
            showFormError(element,report(error));
            return;
          }
          flash(report(error));
        }
      } finally {
        delete element.dataset.pending;
        element.removeAttribute('aria-busy');
        controls.forEach(control => { control.disabled = false; });
      }
    });
  }
  return {
    active, api, signal, workspace, account, args, state, reload, go, notify: flash,
    manager: canManage(workspace ?? {}), enterprise: workspace?.kind === 'enterprise', merchant: true,
    async all(endpoint) {
      const items = [];
      const divider = endpoint.includes('?') ? '&' : '?';
      for (let offset = 0; ; offset += 100) {
        const result = await api(endpoint + divider + 'limit=100&offset=' + offset);
        items.push(...result.items);
        if (result.items.length < 100) return items;
      }
    },
    html(content) {
      if (!active()) return;
      main.innerHTML = content;
      labelScrollableTables(main);
      if (typeof StudioGlass !== 'undefined') StudioGlass.schedule();
    },
    form(name, callback) { on('[data-form="' + name + '"]', 'submit', element => callback(new FormData(element))); },
    submit(name, callback) { on('[data-form="' + name + '"]', 'submit', node => callback(new FormData(node), node)); },
    click(name, callback) { on('[data-' + name + ']', 'click', element => callback(element.getAttribute('data-' + name), element)); },
    complete(text) { if (active()) { flash(text); reload(); } },
  };
}

function login(ctx) {
  menu.hidden = true;
  mountStudioAuth(ctx, main, true, () => {
    resetSessionView();
    ctx.reload();
  });
}

function updateMenu(workspaces, workspace, page, canUsePlatform, platform = false) {
  const groups = [...(canUsePlatform ? [['平台管理', [...platformRoutes.keys()]]] : []), ...(workspace ? merchantGroups : [])];
  const name = id => platformRoutes.get(id)?.label ?? pages[id][0];
  searchPages = groups.flatMap(([, ids]) => ids.map(id => ['#' + id, name(id)]));
  scopeLabel.textContent = platform ? '作用范围' : '企业工作区';
  const temporary = document.createElement('div');
  temporary.innerHTML = select('workspace', platform ? [['', '平台范围']] : workspaces.map(item => [item.id, item.name]), workspace?.id);
  workspaceSelect.replaceChildren(...temporary.firstElementChild.children);
  workspaceSelect.disabled = platform || !workspace;
  workspaceSelect.value = platform ? '' : workspace?.id ?? '';
  document.querySelector('#merchantRole').textContent = platform ? '平台操作者' : roleNames[workspace?.role] ?? '';
  nav.innerHTML = groups.map(([label, ids]) => '<div class="merchant-nav-group" role="group" aria-label="' + h(label) +
    '"><span aria-hidden="true">' + h(label) + '</span>' + ids.map(id =>
    '<a class="navitem' + (id === page ? ' active' : '') + '" href="#' + id + '"' +
    (id === page ? ' aria-current="page"' : '') + '>' + studioIcon(platformRoutes.get(id)?.icon ?? merchantIcons[id] ?? id) + '<span>' + h(name(id)) + '</span></a>').join('') + '</div>').join('') + findNavigation;
  pageSelect.replaceChildren(...groups.map(([label, ids]) => {
    const group = document.createElement('optgroup');
    group.label = label;
    group.append(...ids.map(id => new Option(name(id), id, false, id === page)));
    return group;
  }));
  if (groups.length && !searchPages.some(([href]) => href === '#' + page)) {
    const prompt = new Option('选择后台页面', '', true, true);
    prompt.disabled = true;
    pageSelect.prepend(prompt);
    pageSelect.value = '';
  }
  menu.hidden = !groups.length;
}

async function checkPlatformAccess(accountId, signal, required) {
  if (!required && platformAccess !== undefined) return platformAccess;
  try {
    const context = await request('/v1/platform/context', {accountId, signal});
    if (!signal.aborted) return platformAccess = context?.role === 'platform_operator' && context.account?.id === accountId;
  } catch (error) {
    if (signal.aborted || error.status === 401) throw error;
    if (error.code === 'PLATFORM_OPERATOR_REQUIRED') return platformAccess = false;
    if (required) throw error;
  }
  return false;
}

async function showPlatform(ctx, fragment, workspaces, workspace) {
  const {mountPlatformPage, platformErrorMessage, platformLocation} = await import('./platform-views.js');
  if (!ctx.active()) return;
  const target = platformLocation(fragment);
  if (target.directoryRoute) platformDirectory = target.directoryRoute;
  updateMenu(workspaces, workspace, 'platform/' + target.page, true, true);
  ctx.html('<section id="platformContent" aria-label="平台管理"><p role="status">正在读取平台数据…</p></section>');
  const surface = main.querySelector('#platformContent');
  try {
    await mountPlatformPage({target, main:surface, signal:ctx.signal, accountId:ctx.account.id, prefix:'platform/',
      directoryRoute:platformDirectory, navigate:route => ctx.go('platform/' + route), notify:flash,
      html(content) { surface.innerHTML = content; globalThis.StudioGlass?.schedule(); },
      accessLost(error) {
        if (![401,403].includes(error.status)) return false;
        ctx.reload();
        return true;
      },
    });
  } catch (error) {
    if (!ctx.active()) return;
    if ([401,403].includes(error.status)) throw error;
    surface.innerHTML = sectionTitle(error.status === 404 ? '记录不可用' : '读取失败', platformErrorMessage(error),
      (target.workspaceId ? '<a class="smallbtn" href="#platform/' + h(platformDirectory) + '">返回客户目录</a> ' : '') +
      '<button class="smallbtn" type="button" data-retry>重新读取</button>');
  }
  if (ctx.active()) ctx.click('retry', ctx.reload);
}

function deniedPlatform(ctx, workspaces, workspace) {
  updateMenu(workspaces, workspace, '', false);
  ctx.html(sectionTitle('当前账号没有平台权限', '请切换至已授权的平台操作者账号。',
    '<button class="primary" type="button" data-sign-out>切换账号</button>'));
  ctx.click('sign-out', logout);
}

async function render() {
  closeSearch();
  searchContext = null;
  searchPages = [];
  activeRender?.abort();
  const controller = new AbortController();
  activeRender = controller;
  const [route, ...args] = location.hash.slice(1).split('/');
  const page = Object.hasOwn(pages, route) ? route : 'members';
  let platform = route.split('?')[0] === 'platform';
  sharedLinks.disconnect();
  if (['products','commerce','customer','copy-review','rights','feishu'].includes(page)) sharedLinks.observe(main,{childList:true,subtree:true});
  const anonymous = makeContext(controller, null, args);
  main.setAttribute('aria-busy', 'true');
  main.innerHTML = '<p role="status">正在读取后台数据…</p>';
  let authorized = false;
  let eligible = [], workspace;
  try {
    const { workspaces, account } = await request('/v1/auth/me', { signal: controller.signal, accountId: currentAccountId });
    if (!anonymous.active()) return;
    if (account.id !== currentAccountId) {
      resetSessionView();
      currentAccountId = account.id;
    }
    eligible = workspaces.filter(canManage);
    workspace = eligible.find(item => item.id === workspaceId) ?? eligible[0];
    const canUsePlatform = await checkPlatformAccess(account.id, controller.signal, platform || (!workspace && !location.hash));
    if (!anonymous.active()) return;
    if (platform && !canUsePlatform) {
      connectAppearance(workspace?.id, account.id);
      deniedPlatform(anonymous, eligible, workspace);
      return;
    }
    if (!workspace && canUsePlatform && !location.hash) {
      history.replaceState(null, '', '#platform/overview');
      platform = true;
    }
    const ctx = makeContext(controller, workspace, args, account);
    if (platform) {
      const appearance = workspace ?? workspaces.find(item => item.kind === 'personal' && item.role === 'owner') ??
        workspaces.find(item => item.role === 'owner');
      connectAppearance(appearance?.id, account.id);
      await showPlatform(ctx, location.hash.slice(1).split('/').slice(1).join('/'), eligible, workspace);
    } else if (!workspace) {
      connectAppearance(null);
      updateMenu(eligible, workspace, '', canUsePlatform, canUsePlatform);
      anonymous.html(sectionTitle('当前账号没有管理权限', '请用企业所有者或管理员账号打开后台。') +
        '<a class="plain" href="/">返回普通工作台</a> <button class="smallbtn" data-sign-out>切换账号</button>');
      anonymous.click('sign-out', logout);
      return;
    } else {
      await ctx.api('/v1/merchant/context');
      if (!ctx.active()) return;
      authorized = true;
      searchContext = ctx;
      workspaceId = workspace.id;
      sessionStorage.setItem(workspaceKey, workspace.id);
      connectAppearance(workspace.id, account.id);
      updateMenu(eligible, workspace, page, canUsePlatform);
      listenWorkspaceUpdates(ctx, true);
      await pages[page][1](ctx);
    }
    if (!ctx.active()) return;
    if (renderedLocation && renderedLocation !== location.hash) {
      window.scrollTo({top:0, behavior:'instant'});
      const heading = main.querySelector('h1');
      if (heading && document.activeElement === document.body) {
        heading.tabIndex = -1;
        heading.focus({preventScroll:true});
      }
    }
    renderedLocation = location.hash;
  } catch (error) {
    if (controller.signal.aborted) return;
    if (error.status === 401) {
      resetSessionView();
      login(anonymous);
      if (error.code === 'STUDIO_ACCOUNT_CHANGED') flash(report(error));
      return;
    }
    if (platform && error.code === 'PLATFORM_OPERATOR_REQUIRED') {
      platformAccess = false;
      deniedPlatform(anonymous, eligible, workspace);
      return;
    }
    if (!authorized) menu.hidden = true;
    const missing = authorized && args.length && (error.status === 403 || error.status === 404);
    const back = authorized && args.length ? '<a class="smallbtn" href="#' + page + '">返回' + h(pages[page][0]) + '</a>' : '';
    anonymous.html(sectionTitle(missing ? '记录不可用' : '后台读取失败',
      missing ? '记录可能已移除，或当前账号的访问权限已变更。' : report(error),
      back + '<button type="button" class="smallbtn" data-retry>重新读取</button>'));
    anonymous.click('retry', () => anonymous.reload());
  } finally {
    if (!controller.signal.aborted) main.removeAttribute('aria-busy');
  }
}

async function logout() {
  if (!currentAccountId) return;
  try {
    await request('/v1/auth/logout', { method: 'POST', accountId: currentAccountId });
    resetSessionView();
    void render();
  } catch (error) {
    if (error.status === 401) void render();
    else flash(report(error));
  }
}

workspaceSelect.addEventListener('change', () => {
  if (workspaceSelect.disabled) return;
  connectAppearance(null);
  workspaceId = workspaceSelect.value;
  sessionStorage.setItem(workspaceKey, workspaceId);
  state = freshState();
  const page = location.hash.slice(1).split('/')[0];
  const target = Object.hasOwn(pages, page) ? page : 'members';
  if (location.hash === '#' + target) void render();
  else location.hash = target;
});
pageSelect.addEventListener('change', () => { location.hash = pageSelect.value; });
document.querySelector('#merchantLogout').addEventListener('click', logout);
window.addEventListener('hashchange', () => { if (location.hash !== '#merchantContent') void render(); });
void render();
