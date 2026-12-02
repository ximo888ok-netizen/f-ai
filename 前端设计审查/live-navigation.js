import { bindNavigationSearch } from './live-nav-search.js';
import { bindSectionMenu, groupedLinks, workbenchMenu, workbenchRestricted, workbenchTab } from './studio-menus.js';
import { h, path } from './live-ui.js';
import { preferenceLabels } from './studio-nav-labels.js';

const panels = { desk: 'workbench', chat: 'chat', library: 'plugins', data: 'knowledge', resources: 'knowledge',
  capabilities: 'experts', skills: 'experts', customer: 'ai-service', commerce: 'ai-ops', 'copy-review': 'copywriting' };
const scenePanels = { image: 'image-studio', video: 'video-studio', operations: 'ai-ops', 'customer-service': 'ai-service', copywriting: 'copywriting' };

export function workspaceNavigation(pages) {
  const rail = document.querySelector('#appSidebar'), nav = document.querySelector('#nav');
  const menu = document.querySelector('#studioMenu'), veil = document.querySelector('#sidebarBackdrop');
  const showSections = bindSectionMenu(document.querySelector('#workbenchNav'), document.querySelector('#workbenchTabs'), workbenchMenu);
  const business = document.querySelector('.business-root'), mobile = matchMedia('(max-width:900px)');
  const imageMenu = document.querySelector('#imageToolMenu'), recent = document.querySelector('#recentTasks');
  let current;
  const closeSearch = bindNavigationSearch(nav, {
    current: () => current,
    pages: ctx => [
      ...Object.entries(pages).filter(([route]) => route !== 'admin' && (ctx?.manager || !workbenchRestricted.has(route)))
        .map(([route, [label]]) => [route === 'chat' ? '#chat/new' : '#' + route, label]),
      ...Object.values(workbenchMenu).flat(2).filter(([route]) => ctx?.manager || !workbenchRestricted.has(route))
        .filter(([route, label]) => pages[route.split('/')[0]]?.[0] !== label).map(([route, label]) => ['#' + route, label]),
      ['#settings/appearance','界面风格与材质'], ['#settings/feedback','意见反馈'],
      ['#settings/diagnostics','服务诊断'],
      ...Object.entries(preferenceLabels).map(([key, label]) => ['#settings/preferences/' + key, label]),
    ],
  });
  let collapsed = false;
  function layoutMenu(open = false) {
    rail.inert = !rail.hidden && (mobile.matches ? !open : collapsed);
    rail.classList.toggle('mobile-open', mobile.matches && open);
    rail.classList.toggle('desktop-hidden', !mobile.matches && collapsed);
    veil.hidden = !(mobile.matches && open);
    veil.classList.toggle('open', !veil.hidden);
    menu.setAttribute('aria-expanded', String(mobile.matches ? open : !collapsed));
  }
  menu.onclick = () => {
    if (!mobile.matches) collapsed = !collapsed;
    layoutMenu(!rail.classList.contains('mobile-open'));
  };
  veil.onclick = () => { layoutMenu(); menu.focus(); };
  nav.addEventListener('click', event => { if (event.target.closest('a')) layoutMenu(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !veil.hidden && !document.querySelector('dialog[open]')) { layoutMenu(); menu.focus(); }
  });
  mobile.addEventListener('change', () => layoutMenu());
  return (route, ctx) => {
    closeSearch();
    current = ctx.account ? ctx : null;
    rail.hidden = menu.hidden = !ctx.account;
    layoutMenu();
    for (const section of document.querySelectorAll('.main-stage > .view-panel')) section.classList.remove('active');
    const id = ctx.account && (ctx.section ? scenePanels[ctx.section] : panels[route]);
    const stage = document.getElementById('view-' + (id || 'workbench'));
    stage.classList.add('active');
    stage.append(business);
    stage.scrollTop = 0;
    showSections(ctx.account ? workbenchTab(route, ctx.args) : '', key => ctx.manager || !workbenchRestricted.has(key));
    imageMenu.hidden = !ctx.account || route !== 'create' || ctx.args[0] !== 'image';
    imageMenu.open = false;
    recent.hidden = !ctx.account || route !== 'tasks' || ctx.args.length > 0;
    const items = document.querySelector('#imageToolsNav');
    items.replaceChildren();
    if (!imageMenu.hidden) {
      ctx.api('/v1/plugins').then(catalog => {
        if (!ctx.active()) return;
        const tools = catalog.items.find(p => p.id === 'image')?.capabilities ?? [];
        const rows = [];
        for (let i = 0; i < tools.length; i += 6) rows.push(tools.slice(i, i + 6).map(tool =>
          [tool.id === 'image.main-image' ? 'desk/image' : 'create/image/' + path(tool.id), tool.name]));
        items.innerHTML = groupedLinks(rows, 'smallbtn');
        for (const link of items.querySelectorAll('a')) if (link.hash === location.hash) link.setAttribute('aria-current', 'page');
      }).catch(() => { if (ctx.active()) items.textContent = '工具读取失败'; });
    }
    const records = recent.querySelector('[data-rail-items]');
    records.replaceChildren();
    const count = recent.querySelector('[data-recent-count]');
    count.textContent = '';
    if (!recent.hidden) {
      import('./live-agent-tools.js').then(({ recentTasks }) => recentTasks(ctx)).then(data => {
        if (!ctx.active()) return;
        const tasks = data.items.slice(0, 3);
        count.textContent = tasks.length;
        records.innerHTML = tasks.map(task => '<a class="smallbtn" href="#' + h(task.route) +
          '" title="' + h(task.detail) + '">' + h(task.title) + '</a>').join('') || '暂无任务';
      }).catch(() => { if (ctx.active()) records.textContent = '任务读取失败'; });
    }
  };
}
