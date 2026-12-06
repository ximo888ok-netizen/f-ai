import { libraryTabs } from './library-directory.js';
import { studioIcon } from './studio-icons.js';
import { confirmDialog, h } from './live-ui.js';

const SCENES = [
  { id: 'image', route: 'desk/image', title: '图片生成', icon: 'image', tag: '视觉创作', desc: '主图、详情长图、模特换装、抠图与多 SKU 批量出图，支持多层 PSD 导出。' },
  { id: 'video', route: 'desk/video', title: '视频生成', icon: 'video', tag: '视觉创作', desc: '商品短视频成片、分镜脚本编排、画面换装与多比例视频导出。' },
  { id: 'customer', route: 'desk/customer', title: '客服工作台', icon: 'service', tag: '店铺经营', desc: '拼多多、抖店、千牛三平台店铺统一接待、知识库自动回复与工单跟进。' },
  { id: 'operations', route: 'desk/operations', title: '平台运营', icon: 'operations', tag: '店铺经营', desc: '评价同步与回评、拼多多推广监控、合规邀评及商品标题卖点优化。' },
  { id: 'copywriting', route: 'desk/copywriting', title: '电商文案', icon: 'copywriting', tag: '内容营销', desc: '按平台规范生成商品标题与卖点，发布前自动排查字数限制与违规用词。' },
];

export async function workbenchMarket(ctx) {
  const [catalog, policies] = await Promise.all([
    ctx.api('/v1/plugins'),
    ctx.enterprise && ctx.manager ? ctx.api('/v1/merchant/features') : null,
  ]);
  if (!ctx.active()) return;

  const plugins = new Map(catalog.items.map(p => [p.id, p]));
  const features = new Map((policies?.items ?? []).map(f => [f.id, f]));
  const rows = SCENES.filter(s => plugins.has(s.id)).map(scene => {
    const plugin = plugins.get(scene.id);
    const policy = features.get(scene.id);
    const enabled = !plugin.platformDisabled && (policy?.enabled ?? plugin.enabled);
    return { ...scene, plugin, policy, enabled, count: plugin.capabilities?.length ?? 0 };
  });

  ctx.html(
    `<section class="lib-directory wb-market-directory" aria-label="工作台市场">` +
    `<h1 class="lib-sr">能力中心</h1>` +
    `<div class="lib-top">${libraryTabs('workbenches')}` +
    `<div class="lib-tools"><label class="lib-search">${studioIcon('search')}` +
    `<input type="search" data-wb-search aria-label="搜索工作台" placeholder="搜索工作台"></label></div></div>` +
    `<div class="wb-market-filters" role="group" aria-label="工作台分类">` +
    `<button type="button" data-wb-cat="all" aria-pressed="true">全部 (${rows.length})</button>` +
    `<button type="button" data-wb-cat="视觉创作" aria-pressed="false">视觉创作</button>` +
    `<button type="button" data-wb-cat="店铺经营" aria-pressed="false">店铺经营</button>` +
    `<button type="button" data-wb-cat="内容营销" aria-pressed="false">内容营销</button>` +
    `</div><p class="live-muted" role="status" data-wb-status></p>` +
    `<div class="wb-market-grid" data-wb-grid>${rows.map(r =>
      `<article class="card wb-market-card" data-wb-card="${h(r.id)}" data-wb-cat-name="${h(r.tag)}">` +
      `<div class="wb-market-card-head">` +
      `<span class="lib-avatar">${studioIcon(r.icon)}</span>` +
      `<div class="wb-market-card-title"><h3>${h(r.title)}</h3><small>${h(r.tag)} · ${r.plugin.platformDisabled ? '平台已暂停' : r.count + ' 项能力'}</small></div>` +
      `<button type="button" class="wb-switch" role="switch" aria-checked="${r.enabled}" aria-label="启用${h(r.title)}" data-wb-toggle="${h(r.id)}"${!ctx.manager || r.plugin.platformDisabled ? ' disabled' : ''}><span class="wb-switch-thumb"></span></button>` +
      `</div><p>${h(r.desc)}</p>` +
      `<div class="wb-market-card-foot"><span class="wb-market-state">${r.enabled ? '已启用' : '未启用'}</span>` +
      `<a class="smallbtn" href="#${h(r.route)}">进入工作台 →</a></div></article>`
    ).join('')}</div>` +
    `<p class="live-muted" data-wb-empty hidden>没有符合条件的工作台。</p></section>`
  );

  const root = document.querySelector('.wb-market-directory');
  const search = root.querySelector('[data-wb-search]');
  const statusEl = root.querySelector('[data-wb-status]');
  const emptyEl = root.querySelector('[data-wb-empty]');
  let activeCat = 'all';

  function filterCards() {
    const q = search.value.trim().toLowerCase();
    const cards = [...root.querySelectorAll('[data-wb-card]')];
    for (const card of cards) {
      const catOk = activeCat === 'all' || card.dataset.wbCatName === activeCat;
      const textOk = !q || card.textContent.toLowerCase().includes(q);
      card.hidden = !(catOk && textOk);
    }
    emptyEl.hidden = cards.some(c => !c.hidden);
  }

  search.addEventListener('input', filterCards);
  root.querySelector('.wb-market-filters').addEventListener('click', e => {
    const btn = e.target.closest('[data-wb-cat]');
    if (!btn) return;
    activeCat = btn.dataset.wbCat;
    for (const b of root.querySelectorAll('[data-wb-cat]')) b.setAttribute('aria-pressed', String(b.dataset.wbCat === activeCat));
    filterCards();
  });

  root.addEventListener('click', async e => {
    const toggle = e.target.closest('[data-wb-toggle]');
    if (!toggle || toggle.disabled) return;
    const row = rows.find(r => r.id === toggle.dataset.wbToggle);
    if (!row) return;
    const nextEnabled = !row.enabled;
    if (!nextEnabled && !(await confirmDialog('停用场景工作台', `停用「${row.title}」将阻止提交该模块的新任务，确认继续？`))) return;
    toggle.disabled = true;
    try {
      if (row.policy) {
        const { mode, version, revision, memberIds } = row.policy;
        await ctx.api('/v1/merchant/features/' + encodeURIComponent(row.id), {
          method: 'PUT', body: { enabled: nextEnabled, mode, version, revision, memberIds },
        });
      } else {
        await ctx.api('/v1/plugins/' + encodeURIComponent(row.id) + '/state', { method: 'PUT', body: { enabled: nextEnabled } });
      }
      if (ctx.active()) ctx.reload();
    } catch (error) {
      if (ctx.active()) { statusEl.textContent = error.message; toggle.disabled = !ctx.manager; }
    }
  });
}
