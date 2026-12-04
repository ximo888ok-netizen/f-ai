import { workbenchLabels } from './studio-nav-labels.js';
import { experts } from './live-experts.js';
import { action, dividedMenu, grid, h, heading, item, link, notice, panel, path } from './live-ui.js';
import { cardTitle } from './live-task-fields.js';
import { mediaSkillRoute } from './studio-sections.js';

export const getCatalog = async ctx => {
  const directory = await ctx.api('/v1/plugins');
  return [...directory.items, directory.models];
};
export const capLink = capability => capability.id.startsWith(capability.pluginId+'.skill-') ? mediaSkillRoute(capability.pluginId,capability.id) :
  capability.endpoint ? 'customer' : 'create/' + capability.pluginId + '/' + capability.id;
export const displayStatus = (plugin, capability, ctx) => !plugin.enabled ? '工作区已停用' :
  plugin.id === 'operations' && !ctx.manager ? '需要工作区管理员权限' : capability.available ? '可用' : '服务未配置';

function catalogLink(name, route, detail) {
  return '<a class="live-catalog-link" href="#' + h(route) + '"><strong>' + h(name) +
    '</strong><small>' + h(detail) + '</small></a>';
}

function catalogGroup(title, markup) {
  return '<details class="card live-panel live-fold"><summary>' + h(title) +
    '</summary><div class="live-catalog-grid">' + markup + '</div></details>';
}

export function creationStart(plugins, ctx) {
  const primary = ['image', 'video', 'copywriting'];
  const entry = plugin => catalogLink(plugin.name, 'create/' + plugin.id,
    !plugin.enabled ? '当前未开放' : plugin.id === 'operations' && !ctx.manager ? '需要管理员权限' :
      plugin.capabilities.length + ' 项能力');
  const featured = primary.map(id => plugins.find(p => p.id === id)).filter(Boolean);
  const others = plugins.filter(p => !primary.includes(p.id));
  return heading('创作台') + panel('制作内容', '<div class="live-catalog-grid">' + featured.map(entry).join('') + '</div>') +
    (others.length ? catalogGroup('其他创作能力（' + others.length + '）', others.map(entry).join('')) : '') +
    link('浏览能力中心', 'capabilities');
}

export function capabilityLinks(plugin, ctx) {
  const options = [...plugin.capabilities].sort((a, b) => Number(b.available) - Number(a.available));
  return options.map(cap => catalogLink(cardTitle(cap), capLink(cap), displayStatus(plugin, cap, ctx) + ' · ' + cap.cost + ' 积分'));
}

export function capabilityList(plugin, ctx, localTools) {
  const links = capabilityLinks(plugin, ctx);
  return heading(plugin.name) + (localTools ? '<div class="live-row">' + localTools + '</div>' : '') +
    panel('制作功能', '<div class="live-catalog-grid">' + links.slice(0, 3).join('') + '</div>') +
    (links.length > 3 ? catalogGroup('更多功能（' + (links.length - 3) + '）', dividedMenu(links.slice(3))) : '');
}

export async function library(ctx) {
  if (ctx.args[0] === 'experts') return experts(ctx);
  const {aiAssets} = await import('./live-ai-assets.js');
  return aiAssets(ctx);
}

export async function capabilityFavorites(ctx) {
  const [plugins, settings] = await Promise.all([getCatalog(ctx), ctx.api('/v1/settings')]);
  const favorites = new Set(settings.preferences.favoriteCapabilities ?? []);
  const available = plugins.flatMap(plugin => plugin.capabilities.map(capability=>({plugin,capability})));
  const savedItems = () => {
    const cards = available.filter(({capability}) => favorites.has(capability.id)).map(({plugin,capability:c}) =>
      item(cardTitle(c),displayStatus(plugin,c,ctx)+' · '+c.cost+' 积分',link('详情',capLink(c)) + action('取消收藏','favorite',c.id)));
    return cards.length ? '<div class="live-grid">' + cards.join('') + '</div>' : notice('暂无收藏。');
  };
  ctx.html(heading('我的收藏') + link('返回能力中心','capabilities/skills') +
    panel('收藏能力','<form class="live-form" data-form="add-favorite"><label>选择能力<select name="capabilityId" required>' +
      '<option value="">请选择</option>' + available.filter(({capability:c})=>!favorites.has(c.id)).map(({capability:c,plugin})=>
        '<option value="'+h(c.id)+'">'+h(plugin.name+' · '+cardTitle(c))+'</option>').join('') +
      '</select></label><button class="smallbtn" type="submit">收藏</button></form>') +
    '<div data-live-favorites>'+savedItems()+'</div>');
  let pending = false;
  async function save(id,add) {
    if (pending || !id) return;
    pending = true;
    try {
      const next=new Set(favorites);
      if (add) next.add(id); else next.delete(id);
      await ctx.api('/v1/settings', { method:'PATCH', body:{ favoriteCapabilities:[...next] } });
      if (ctx.active()) ctx.reload();
    } finally {pending=false;}
  }
  ctx.submit('add-favorite',data=>save(data.get('capabilityId'),true));
  ctx.click('favorite',id=>save(id,false));
}

export async function manager(ctx) {
  const plugins = await getCatalog(ctx);
  ctx.html(heading(workbenchLabels.manager, '查看当前工作区可用的功能。') + grid(...plugins.map(plugin => panel(plugin.name,
    item(plugin.platformDisabled ? '平台已暂停' : plugin.enabled ? '已启用' : '已停用', plugin.capabilities.filter(cap => cap.available).length + ' 项已配置能力',
      ctx.manager && !ctx.enterprise && !plugin.platformDisabled ? action(plugin.enabled ? '停用' : '启用', 'plugin-state', plugin.id) : '') +
    link('查看能力', 'create/' + plugin.id)))));
  ctx.click('plugin-state', async id => {
    const plugin = plugins.find(plugin => plugin.id === id);
    await ctx.api('/v1/plugins/' + path(id) + '/state', { method: 'PUT', body: { enabled: !plugin.enabled } });
    ctx.reload();
  });
}
