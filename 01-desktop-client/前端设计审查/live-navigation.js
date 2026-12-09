import { groupedLinks, workbenchMenu, workbenchRestricted, workbenchTab } from './studio-menus.js';
import { bindNavigationSearch } from './live-nav-search.js';
import { studioIcon } from './studio-icons.js';
import { date, h, path } from './live-ui.js';
import { preferenceLabels, workbenchLabels } from './studio-nav-labels.js';
import { agentConversationsChanged, agentSelectionKey, listAgentConversationIndex } from './live-agent-store.js?v=desk-layout-20261209';

const panels = { desk: 'workbench', chat: 'chat', library: 'plugins', assets: 'plugins', resources: 'knowledge',
  capabilities: 'experts', skills: 'experts', customer: 'ai-service', commerce: 'ai-ops', 'copy-review': 'copywriting' };
const scenePanels = { image: 'image-studio', video: 'video-studio', operations: 'ai-ops', 'customer-service': 'ai-service', copywriting: 'copywriting' };
// Several workspace pages share the workbench's DOM panel. Scope their material by resolved route.
const workspacePages = new Set(['chat', 'capabilities', 'skills', 'library', 'assets', 'resources', 'cloud-assets',
  'models', 'settings', 'account', 'inbox', 'tasks', 'projects', 'schedules', 'team']);

const conversationDay = new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric'});

function conversationRow(item,selected) {
  const title = item.title || '未命名对话';
  const updated = Date.parse(item.updatedAt);
  const time = Number.isFinite(updated) ?
    '<time class="recent-conversation-time" aria-hidden="true" datetime="'+new Date(updated).toISOString()+'">'+conversationDay.format(updated)+'</time>' : '';
  const tooltip = time ? title+' · '+date(item.updatedAt) : title;
  return '<a class="nav-item recent-conversation" href="#chat/thread/'+path(item.id)+'"'+
    (item.id===selected?' aria-current="page"':'')+' title="'+h(tooltip)+'"><span>'+h(title)+'</span>'+time+'</a>';
}

function mountConversationRail(rail,route,ctx) {
  const list=rail.querySelector('[data-conversation-list]'), key=agentSelectionKey(ctx);
  let revision=0, pending=Promise.resolve();
  const refresh=()=>{
    const current=++revision;
    pending=pending.then(async()=>{
      const active=()=>ctx.active() && current===revision;
      if(!active())return;
      try {
        const {preferences}=await ctx.api('/v1/settings');
        if(!active() || preferences.rememberConversations===false)return;
        const recent=await listAgentConversationIndex(ctx,preferences.syncAgentConversations===true);
        if(!active())return;
        const selected=route!=='chat' ? '' : ctx.args[0]==='thread' ? ctx.args[1] :
          location.hash==='#chat' ? sessionStorage.getItem(key) : '';
        list.innerHTML=recent.filter(item=>!item.archived && !item.draftOnly).slice(0,8)
          .map(item=>conversationRow(item,selected)).join('') ||
          '<p class="conversation-rail-note">暂无会话</p>';
        rail.hidden=false;
      } catch {
        if(active()){list.innerHTML='<p class="conversation-rail-note">会话读取失败</p>';rail.hidden=false;}
      }
    });
  };
  window.addEventListener(agentConversationsChanged,event=>{if(event.detail===key)refresh();},{signal:ctx.signal});
  refresh();
}

export function workspaceNavigation(pages) {
  const rail = document.querySelector('#appSidebar'), nav = document.querySelector('#nav');
  const menu = document.querySelector('#studioMenu'), veil = document.querySelector('#sidebarBackdrop');
  const business = document.querySelector('.business-root'), mobile = matchMedia('(max-width:900px)');
  for (const node of document.querySelectorAll('[data-studio-label]')) {
    node.textContent = workbenchLabels[node.dataset.studioLabel];
  }
  const more = nav.querySelector('.workbench-more');
  const extraPages = nav.querySelector('#workbenchNav');
  const primaryLinks = nav.querySelectorAll('#sidebarMainMode > nav [data-nav], [data-nav="tasks"]');
  const conversationRail=nav.querySelector('[data-conversation-rail]');
  const search = document.querySelector('[data-shell-search]');
  const directRoutes = new Set([...primaryLinks, document.querySelector('[data-shell-inbox]')]
    .map(link => link.hash.slice(1).split('/')[0]));
  const extraGroups = Object.values(workbenchMenu).flat()
    .map(group => group.filter(([route]) => !directRoutes.has(route)));
  let current;
  let previousMenu;
  function updateSections(route) {
    const groups = current ? extraGroups.map(group => group.filter(([key]) =>
      current.manager || !workbenchRestricted.has(key))) : [];
    const html = groupedLinks(groups, 'nav-item');
    if (html !== previousMenu) {
      extraPages.innerHTML = html;
      previousMenu = html;
    }
    for (const link of extraPages.querySelectorAll('a')) {
      const active = link.hash === '#' + route;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (extraPages.querySelector('[aria-current="page"]')) more.open = true;
  }
  const closeSearch = bindNavigationSearch(nav, {
    current: () => current,
    pages: ctx => [
      ...Object.entries(pages).filter(([route]) => !['admin','image-plans'].includes(route) && (ctx?.manager || !workbenchRestricted.has(route)))
        .map(([route, [label]]) => ['#' + route, label]),
      ['#settings/appearance','界面风格与材质'], ['#settings/feedback','意见反馈'],
      ...(ctx?.account?.isSuperAdmin ? [['#settings/diagnostics','服务诊断']] : []),
      ...Object.entries(preferenceLabels).map(([key, label]) => ['#settings/preferences/' + key, label]),
    ],
  });
  let collapsed = false;
  function layoutMenu(open = false) {
    rail.classList.toggle('mobile-open', mobile.matches && open);
    rail.classList.toggle('desktop-hidden', !mobile.matches && collapsed);
    rail.inert = !rail.hidden && (mobile.matches ? !open : collapsed);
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
    if(conversationRail){conversationRail.hidden=true;conversationRail.querySelector('[data-conversation-list]').replaceChildren();}
    current = ctx.account ? ctx : null;
    document.documentElement.toggleAttribute('data-studio-mist', Boolean(current && !ctx.section && workspacePages.has(route)));
    rail.hidden = menu.hidden = !ctx.account;
    search.hidden = !ctx.account;
    layoutMenu();
    for (const section of document.querySelectorAll('.main-stage > .view-panel')) section.classList.remove('active');
    const id = ctx.account && (ctx.section ? scenePanels[ctx.section] : panels[route]);
    const stage = document.getElementById('view-' + (id || 'workbench'));
    stage.classList.add('active');
    stage.append(business);
    stage.scrollTop = 0;
    updateSections(current ? workbenchTab(route, ctx.args) : '');
    const selected = route === 'chat' ? 'chat' : ctx.section === 'image' ? 'image' : route === 'home' || ctx.section ? 'desk' : '';
    if (!ctx.account) return;
    const imageTool = route === 'create' && ctx.args[0] === 'image';
    if(conversationRail && ctx.workspace && !imageTool)mountConversationRail(conversationRail,route,ctx);
    document.querySelector('#sidebarImageMode').classList.toggle('active', imageTool);
    document.querySelector('#sidebarMainMode').classList.toggle('active', !imageTool);
    const navState = route === 'library' && ctx.args[0] === 'experts' ? 'experts' : selected ||
      ({ library:'plugins', resources:'knowledge', capabilities:'experts', tasks:'tasks' })[route];
    for (const item of primaryLinks) {
      if (item.dataset.nav === 'workbench') item.href = '#home';
      const current = (item.dataset.nav === 'workbench' ? 'desk' : item.dataset.nav) === navState;
      item.classList.toggle('active', current);
      if (current) item.setAttribute('aria-current','page'); else item.removeAttribute('aria-current');
    }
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
      if (['chat','tasks','schedules','projects'].includes(route)) {
        const sheet=document.createElement('link');
        sheet.rel='stylesheet';sheet.href='/studio/live-record-controls.css';document.head.append(sheet);
        ctx.signal.addEventListener('abort',()=>sheet.remove(),{once:true});
        import('./live-project-rail.js').then(({mountProjectRail})=>ctx.active() && mountProjectRail(ctx,items,count))
          .catch(()=>{if(ctx.active())items.textContent='分组与任务读取失败';});
        return;
      }
      import('./live-agent-tools.js').then(({ recentTasks }) => ctx.active() && recentTasks(ctx)).then(data => {
        if (!ctx.active()) return;
        const tasks = data.items.slice(0,3);
        count.textContent = tasks.length;
        items.innerHTML = tasks.length ? tasks.map(t => '<a class="recent-item" href="#' + h(t.route) + '" title="' + h(t.detail) +
          '"><span class="recent-dot"></span>' + h(t.title) + '</a>').join('') : '<span class="recent-item">暂无任务</span>';
      }).catch(() => { if (ctx.active()) items.textContent = '任务读取失败'; });
    }
  };
}
