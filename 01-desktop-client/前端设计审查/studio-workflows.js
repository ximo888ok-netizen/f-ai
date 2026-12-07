import { confirmDialog, h } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { workbenchLabels } from './studio-nav-labels.js';

export { deskSections, productionSection } from './studio-sections.js';

const spaces = {
  customer: [workbenchLabels.customer,'根据买家问题和店铺资料拟写回复，在接待会话中核对并发送。','service'],
  operations: [workbenchLabels.commerce,'汇总经营日报、查询授权店铺，在台账中跟进业务记录。','operations'],
  copywriting: ['电商文案','从商品资料生成平台文案，发布前校验标题和卖点。','copywriting'],
};

export function sceneDesk(ctx, kind, sections, initial, actions = '', titleOverride) {
  const [defaultTitle,description] = spaces[kind];
  const title = titleOverride ?? defaultTitle;
  const key = ctx.workspace.id + ':' + location.hash;
  const saved = history.state?.sceneDesk;
  let current = saved?.key === key && sections.some(s=>s.id===saved.tab) ? saved.tab : initial;
  const tabId = id => 'scene-' + kind + '-' + id;
  ctx.html('<section class="scene-desk" data-scene-kind="'+kind+'"><header class="scene-header">' +
    '<div class="scene-heading">' +
    '<h1>'+h(title)+'</h1><p>'+h(description)+'</p></div></header>'+
    '<div class="scene-toolbar"><div role="tablist" aria-label="'+h(title)+'工具">'+sections.map(s=>
      '<button type="button" role="tab" id="'+tabId(s.id)+'-tab" aria-controls="'+tabId(s.id)+'" aria-selected="'+(s.id===current)+'" tabindex="'+(s.id===current?0:-1)+'">'+studioIcon(s.icon)+h(s.label)+
      (s.count!=null?'<span class="scene-tab-count">'+h(s.count)+'</span>':'')+'</button>').join('')+'</div>'+
    (actions?'<nav aria-label="相关工具">'+actions+'</nav>':'')+'</div>'+
    sections.map(s=>'<div class="scene-page" role="tabpanel" id="'+tabId(s.id)+'" aria-labelledby="'+tabId(s.id)+'-tab"'+(s.id===current?'':' hidden')+'>'+s.body+'</div>').join('')+'</section>');
  const root = document.querySelector('.scene-desk');
  if (!ctx.active() || !root) return;
  const tabs = [...root.querySelectorAll('[role=tab]')];
  function activate(index, focus) {
    current = sections[index].id;
    for (const [i, tab] of tabs.entries()) {
      const selected=i===index;
      tab.setAttribute('aria-selected',String(selected)); tab.tabIndex=selected?0:-1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden=!selected;
    }
    history.replaceState({...history.state,sceneDesk:{key,tab:current}},'');
    if (focus) tabs[index].focus();
  }
  tabs.forEach((tab,i)=>{
    tab.onclick=()=>activate(i,false);
    tab.onkeydown=e=>{
      const keys={ArrowRight:(i+1)%tabs.length,ArrowLeft:(i+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1};
      if (Object.hasOwn(keys,e.key)) { e.preventDefault(); activate(keys[e.key],true); }
    };
  });
}

export async function commerceHome(ctx) {
  const [catalog, policies] = await Promise.all([ctx.api('/v1/plugins'),
    ctx.enterprise && ctx.manager ? ctx.api('/v1/merchant/features') : null]);
  if (!ctx.active()) return;
  const layout = document.querySelector('#native-directory-template').content.firstElementChild.cloneNode(true);
  layout.querySelector('#commerce-title').textContent = workbenchLabels.home;
  const plugins = new Map(catalog.items.map(plugin => [plugin.id, plugin]));
  const features = new Map(policies?.items.map(policy => [policy.id, policy]) ?? []);
  const working = catalog.items.filter(plugin => plugin.enabled).length;
  layout.querySelector('[data-live-plan]').textContent = ctx.enterprise ? '企业工作区' : ctx.workspace.kind === 'agent' ? '代理工作区' : '个人工作区';
  layout.querySelector('#enabledPluginCount').textContent = working + ' / ' + plugins.size;
  layout.querySelector('#pluginStatus').textContent = working + ' 个已启用';
  const cards = Array.from(layout.querySelectorAll('[data-scene]'));
  for (const card of cards) {
    const id = card.dataset.scene;
    const plugin = plugins.get(id), policy = features.get(id);
    if (!plugin) { card.remove(); continue; }
    const button = card.querySelector('[data-switch-scene]');
    const status = !plugin.platformDisabled && (policy?.enabled ?? plugin.enabled);
    button.setAttribute('aria-checked',String(status));
    button.disabled = !ctx.manager || plugin.platformDisabled;
    card.querySelector('[data-scene-count]').textContent = plugin.platformDisabled ? '平台已暂停' : plugin.capabilities.length + ' 项能力';
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      const enabled = !status;
      if (!enabled && !(await confirmDialog('停用场景插件', '停用「' + plugin.name + '」将阻止提交该插件的新任务。继续？'))) return;
      button.disabled = true;
      try {
        if (policy) {
          const { mode, version, revision, memberIds } = policy;
          await ctx.api('/v1/merchant/features/' + encodeURIComponent(id), { method: 'PUT', body: { enabled, mode, version, revision, memberIds } });
        } else {
          await ctx.api('/v1/plugins/' + encodeURIComponent(id) + '/state', { method: 'PUT', body: { enabled } });
        }
        if (ctx.active()) ctx.reload();
      } catch (error) {
        if (ctx.active()) { layout.querySelector('[data-directory-status]').textContent = error.message; button.disabled = !ctx.manager; }
      }
    });
  }
  mountDirectory(ctx, layout, card => {
    const plugin = plugins.get(card.dataset.scene);
    return plugin && [card.dataset.pluginName, ...plugin.capabilities.map(c => c.name)].join(' ');
  });
}

export function desktopGuestHome(ctx) {
  const layout = document.querySelector('#native-directory-template').content.firstElementChild.cloneNode(true);
  layout.querySelector('#commerce-title').textContent = workbenchLabels.home;
  layout.querySelector('[data-live-plan]').textContent = '访客';
  layout.querySelector('#enabledPluginCount').closest('.metric-chip').remove();
  layout.querySelector('#pluginStatus').textContent = layout.querySelectorAll('[data-scene]').length + ' 个场景';
  for (const button of layout.querySelectorAll('[data-switch-scene]')) button.remove();
  mountDirectory(ctx, layout, card => card.dataset.pluginName);
}

function mountDirectory(ctx, layout, searchText) {
  const cards = Array.from(layout.querySelectorAll('[data-scene]'));
  const status = document.createElement('p');
  status.dataset.directoryStatus = '';
  status.setAttribute('role','status');
  layout.append(status);
  const library = layout.querySelector('.slot');
  layout.querySelector('#workbenchSearch').addEventListener('input', event => {
    const term = event.target.value.trim().toLowerCase();
    let matches = 0;
    for (const card of cards) {
      const words = searchText(card);
      card.hidden = !words || !words.toLowerCase().includes(term);
      if (!card.hidden) matches++;
    }
    library.hidden = !!term;
    status.textContent = matches ? '' : '没有匹配的插件或能力。';
  });
  const business = document.querySelector('.business-root');
  business.before(layout);
  business.hidden = true;
  ctx.signal.addEventListener('abort', () => {
    layout.remove();
    business.hidden = false;
  }, { once: true });
}
