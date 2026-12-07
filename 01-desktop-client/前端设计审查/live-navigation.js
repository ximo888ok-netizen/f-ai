import { workbenchRestricted } from './studio-menus.js';
import { bindMoreToolsMenu } from './live-more-tools.js';
import { bindTopMenubar } from './live-menubar.js';
import { bindSidebarResize } from './live-sidebar-resize.js';
import { bindNavigationSearch } from './live-nav-search.js';
import { studioIcon } from './studio-icons.js';
import { h, path } from './live-ui.js';
import { preferenceLabels, workbenchLabels } from './studio-nav-labels.js';

const panels = { desk: 'workbench', chat: 'chat', library: 'plugins', assets: 'plugins', resources: 'knowledge',
  capabilities: 'experts', skills: 'experts', customer: 'ai-service', commerce: 'ai-ops', 'copy-review': 'copywriting' };
const scenePanels = { image: 'image-studio', video: 'video-studio', operations: 'ai-ops', 'customer-service': 'ai-service', copywriting: 'copywriting' };
// Several workspace pages share the workbench's DOM panel. Scope their material by resolved route.
const workspacePages = new Set(['chat', 'capabilities', 'skills', 'library', 'assets', 'resources', 'cloud-assets',
  'models', 'settings', 'account', 'inbox', 'tasks', 'projects', 'schedules', 'inspirations', 'team']);

export function workspaceNavigation(pages) {
  const rail = document.querySelector('#appSidebar'), nav = document.querySelector('#nav');
  const menu = document.querySelector('#studioMenu'), veil = document.querySelector('#sidebarBackdrop');
  const business = document.querySelector('.business-root'), mobile = matchMedia('(max-width:900px)');
  for (const node of document.querySelectorAll('[data-studio-label]')) {
    node.textContent = workbenchLabels[node.dataset.studioLabel];
  }
  let current;
  const closeSearch = bindNavigationSearch(nav, {
    current: () => current,
    pages: ctx => [
      ...Object.entries(pages).filter(([route]) => !['admin','image-plans'].includes(route) && (ctx?.manager || !workbenchRestricted.has(route)))
        .map(([route, [label]]) => ['#' + route, label]),
      ['#settings/appearance','界面风格与材质'], ['#settings/feedback','意见反馈'],
      ['#settings/diagnostics','服务诊断'],
      ...Object.entries(preferenceLabels).map(([key, label]) => ['#settings/preferences/' + key, label]),
    ],
  });
  let collapsed = false;
  const syncResizer = bindSidebarResize(rail, document.querySelector('#sidebarResizer'));
  function layoutMenu(open = false) {
    rail.classList.toggle('mobile-open', mobile.matches && open);
    rail.classList.toggle('desktop-hidden', !mobile.matches && collapsed);
    rail.inert = !rail.hidden && (mobile.matches ? !open : collapsed);
    veil.hidden = !(mobile.matches && open);
    veil.classList.toggle('open', !veil.hidden);
    menu.setAttribute('aria-expanded', String(mobile.matches ? open : !collapsed));
    syncResizer(!rail.hidden && !mobile.matches && !collapsed);
  }
  menu.onclick = () => {
    if (!mobile.matches) collapsed = !collapsed;
    layoutMenu(!rail.classList.contains('mobile-open'));
  };
  veil.onclick = () => { layoutMenu(); menu.focus(); };
  rail.addEventListener('click', event => { if (event.target.closest('a')) layoutMenu(); });
  const moreTools = bindMoreToolsMenu(nav.querySelector('#sidebarMainMode > nav.nav-list'), () => layoutMenu());
  const syncMenubar = bindTopMenubar();
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !veil.hidden && !document.querySelector('dialog[open]')) { layoutMenu(); menu.focus(); }
  });
  mobile.addEventListener('change', () => layoutMenu());
  return (route, ctx) => {
    closeSearch();
    moreTools.close();
    syncMenubar(ctx);
    current = ctx.account ? ctx : null;
    document.documentElement.toggleAttribute('data-studio-mist', Boolean(current && !ctx.section && workspacePages.has(route)));
    rail.hidden = menu.hidden = !ctx.account && !ctx.desktopGuest;
    layoutMenu();
    for (const section of document.querySelectorAll('.main-stage > .view-panel')) section.classList.remove('active');
    const id = ctx.account && (ctx.section ? scenePanels[ctx.section] : panels[route]);
    const stage = document.getElementById('view-' + (id || 'workbench'));
    stage.classList.add('active');
    stage.append(business);
    stage.scrollTop = 0;
    const selected = route === 'chat' ? 'chat' : ctx.section === 'image' ? 'image' : route === 'home' || ctx.section ? 'desk' : '';
    if (!ctx.account) {
      if (ctx.desktopGuest) {
        document.querySelector('#sidebarImageMode').classList.remove('active');
        document.querySelector('#sidebarMainMode').classList.add('active');
        nav.querySelector('[data-rail-items]').replaceChildren();
        nav.querySelector('[data-recent-count]').textContent = '';
        moreTools.sync('desk', ctx);
      }
      return;
    }
    const imageTool = route === 'create' && ctx.args[0] === 'image';
    document.querySelector('#sidebarImageMode').classList.toggle('active', imageTool);
    document.querySelector('#sidebarMainMode').classList.toggle('active', !imageTool);
    const navState = route === 'library' && ctx.args[0] === 'experts' ? 'experts' : selected ||
      ({ library:'plugins', assets:'plugins', resources:'knowledge', capabilities:'experts', skills:'experts',
         projects:'projects', schedules:'schedules', inspirations:'inspirations' })[route];
    moreTools.sync(navState, ctx);
    if (imageTool) {
      const items = document.querySelector('#imageToolsNav');
      items.replaceChildren();
      ctx.api('/v1/plugins').then(catalog => {
        if (!ctx.active()) return;
        const tools = catalog.items.find(p => p.id === 'image')?.capabilities ?? [];
        document.querySelector('#sidebarImageMode .tabular').textContent = tools.length + ' 项';
        items.innerHTML = tools.map(tool => '<a class="nav-item' + (tool.id === ctx.args[1] ? ' active' : '') +
          '" href="#' + (tool.id === 'image.main-image' ? 'desk/image' : 'create/image/' + path(tool.id)) + '">' +
          studioIcon('image') + h(tool.name) + '</a>').join('');
      }).catch(() => { if (ctx.active()) items.textContent = '工具读取失败'; });
    } else {
      const items = nav.querySelector('[data-rail-items]'), count = nav.querySelector('[data-recent-count]');
      items.replaceChildren(); count.textContent = '';
      if (!document.querySelector('link[href="/studio/live-record-controls.css"]')) {
        const sheet = document.createElement('link');
        sheet.rel = 'stylesheet';
        sheet.href = '/studio/live-record-controls.css';
        document.head.append(sheet);
      }
      import('./live-project-rail.js').then(({ mountProjectRail }) => ctx.active() && mountProjectRail(ctx, items, count))
        .catch(() => { if (ctx.active()) items.textContent = '分组与任务读取失败'; });
    }
  };
}
