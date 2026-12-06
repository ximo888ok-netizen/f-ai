import { capLink, displayStatus, getCatalog } from './live-catalog.js';
import { libraryTabs } from './library-directory.js';
import { action, h, item, link, notice, panel } from './live-ui.js';
import { cardTitle } from './live-task-fields.js';

export async function capabilityCatalog(ctx) {
  const [plugins, settings] = await Promise.all([getCatalog(ctx), ctx.api('/v1/settings')]);
  if (!ctx.active()) return;
  const favorites = new Set(settings.preferences.favoriteCapabilities ?? []);
  const tile = (plugin, capability, editable) => item(cardTitle(capability),
    displayStatus(plugin, capability, ctx) + ' · ' + capability.cost + ' 积分',
    link('详情', capLink(capability)) + (editable ? action(favorites.has(capability.id) ? '取消收藏' : '收藏', 'favorite', capability.id) : ''));
  const savedItems = () => {
    const cards = plugins.flatMap(plugin => plugin.capabilities.filter(c => favorites.has(c.id)).map(c => tile(plugin, c, false)));
    return cards.length ? '<div class="live-grid">' + cards.join('') + '</div>' : notice('暂无收藏。');
  };
  ctx.html('<section class="lib-directory catalog-directory" aria-label="插件市场"><h1 class="lib-sr">能力中心</h1>' +
    '<div class="lib-top">' + libraryTabs('catalog') + '</div>' +
    '<div class="live-row">'+link('技能运行','skills')+link('专家与专家团','library/experts')+
    link('平台文案校验','copy-review')+link('图片与视频处理','media')+link('Harness 插件','capabilities/harness')+'</div>' +
    '<div class="catalog-toolbar"><input type="search" aria-label="搜索插件能力" placeholder="搜索名称、用途或能力 ID" maxlength="100">' +
    '<select aria-label="插件分类"><option value="">全部插件</option>' + plugins.map(plugin =>
      '<option value="' + h(plugin.id) + '">' + h(plugin.name) + '</option>').join('') + '</select>' +
    '<label><input type="checkbox" data-catalog-available> 仅显示可用</label></div>' +
    panel('我的收藏', '<div data-live-favorites>' + savedItems() + '</div>') +
    '<p class="live-muted" role="status" data-catalog-empty hidden>没有符合条件的插件能力。</p>' +
    plugins.map(plugin => '<details class="card live-panel live-fold" data-catalog-group="' + h(plugin.id) + '"><summary>' + h(plugin.name) +
      '（' + plugin.capabilities.length + '）</summary><div class="live-grid">' +
      plugin.capabilities.map(c => '<div data-catalog-tool="' + h(c.id) + '">' + tile(plugin, c, true) + '</div>').join('') +
      '</div></details>').join('') + '</section>');
  const root = document.querySelector('.catalog-directory');
  const search = root.querySelector('[type=search]'), category = root.querySelector('select');
  const availability = root.querySelector('[data-catalog-available]');
  const groups = [...root.querySelectorAll('[data-catalog-group]')];
  let openGroups;
  function filterCatalog() {
    const query = search.value.trim().toLocaleLowerCase();
    const filtering = Boolean(query || category.value || availability.checked);
    if (filtering && !openGroups) openGroups = new Set(groups.filter(group => group.open));
    for (const [index, group] of groups.entries()) {
      const plugin = plugins[index];
      const tools = [...group.querySelectorAll('[data-catalog-tool]')];
      for (const [offset, tool] of tools.entries()) {
        const cap = plugin.capabilities[offset];
        const matches = [plugin.name, cardTitle(cap), cap.id, cap.description].join(' ').toLocaleLowerCase().includes(query);
        tool.hidden = !matches || (availability.checked && displayStatus(plugin, cap, ctx) !== '可用');
      }
      group.hidden = Boolean(category.value && category.value !== plugin.id) || tools.every(tool => tool.hidden);
      if (filtering) group.open = !group.hidden;
      else if (openGroups) group.open = openGroups.has(group);
    }
    if (!filtering) openGroups = undefined;
    root.querySelector('[data-catalog-empty]').hidden = groups.some(group => !group.hidden);
  }
  search.addEventListener('input', filterCatalog);
  category.addEventListener('change', filterCatalog);
  availability.addEventListener('change', filterCatalog);
  let pendingFavorite = Promise.resolve();
  ctx.click('favorite', id => {
    const update = pendingFavorite.then(async () => {
      if (!ctx.active()) return;
      const next = new Set(favorites);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      await ctx.api('/v1/settings', { method:'PATCH', body:{ favoriteCapabilities:[...next] } });
      if (!ctx.active()) return;
      if (next.has(id)) favorites.add(id); else favorites.delete(id);
      for (const control of root.querySelectorAll('[data-favorite]')) {
        control.textContent = favorites.has(control.dataset.favorite) ? '取消收藏' : '收藏';
      }
      root.querySelector('[data-live-favorites]').innerHTML = savedItems();
    });
    pendingFavorite = update.catch(() => {});
    return update;
  });
}
