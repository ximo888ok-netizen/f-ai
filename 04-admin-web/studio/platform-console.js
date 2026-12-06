import { h, heading, link } from './live-ui.js';
import { applyCrossAppLinks, sectionTitle } from './merchant-ui.js';
import { bindStudioAppearance } from './studio-appearance.js';
import { mountStudioAuth } from './studio-auth.js';
import { bindSectionMenu, bindSettingsDrawer, platformMenu } from './studio-menus.js';
import { bindPageActions } from './studio-page-actions.js';
import { requestStudio } from './studio-session.js';
import { mountPlatformPage, platformErrorMessage as errorMessage, platformLocation } from './platform-views.js';

applyCrossAppLinks();
const main = document.querySelector('#platformContent');
const menu = document.querySelector('.platform-menu');
const tabs = document.querySelector('#platformNav');
const showSections = bindSectionMenu(document.querySelector('#platformPrimary'), tabs, platformMenu);
const drawer = document.querySelector('#platformPrefs');
const closeDrawer = bindSettingsDrawer(drawer);
bindPageActions(main);
const notice = document.querySelector('#platformNotice');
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
  const target = platformLocation(location.hash.slice(1));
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
    updateMenu(account, target.page);
    if (target.directoryRoute) directoryRoute = target.directoryRoute;
    await mountPlatformPage({target, signal, main, accountId: account.id, directoryRoute, html: show, notify,
      navigate(fragment) {
        if (location.hash === '#' + fragment) void render({ focusHeading: true });
        else location.hash = fragment;
      },
      accessLost(error) {
        if (signal.aborted) return true;
        if (![401, 403].includes(error.status)) return false;
        accountChanged(error);
        void render();
        return true;
      },
    });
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
      (target.workspaceId && authorized ? link('返回客户目录', directoryRoute) : '') + '</div>');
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
