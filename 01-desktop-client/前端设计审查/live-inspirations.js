import { INSPIRATION_CATEGORIES, INSPIRATION_ITEMS, coverArtSvg } from './live-inspirations-data.js';
import { h } from './live-ui.js';

const SEARCH_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const STAR_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l2.6 5.4 6 .9-4.3 4.2 1 6-5.3-2.8-5.3 2.8 1-6-4.3-4.2 6-.9z"/></svg>';

export async function inspirationsPage(ctx) {
  let favorites = new Set();
  try {
    const { preferences } = await ctx.api('/v1/settings');
    if (!ctx.active()) return;
    favorites = new Set(Array.isArray(preferences?.favoriteInspirations) ? preferences.favoriteInspirations : []);
  } catch {
    if (!ctx.active()) return;
  }

  let activeCat = '全部';
  let onlyFav = false;
  let query = '';
  let previewId = '';

  ctx.html(
    `<section class="wb-insp-page" data-inspirations-pane>` +
    `<div class="wb-insp-head"><h1>灵感</h1><div class="wb-insp-tools">` +
    `<label class="wb-search-pill">${SEARCH_ICON}<input type="search" data-insp-search placeholder="搜索灵感关键词" aria-label="搜索灵感关键词"></label>` +
    `<button type="button" class="wb-fav-toggle" data-insp-fav-filter aria-pressed="false">${STAR_ICON}<span>我的收藏</span><em data-insp-fav-count>0</em></button>` +
    `</div></div>` +
    `<nav class="wb-insp-cats" aria-label="灵感分类">` +
    INSPIRATION_CATEGORIES.map(c => `<button type="button" class="wb-cat-pill" data-insp-cat="${h(c)}" aria-pressed="${c === '全部'}">${h(c)}</button>`).join('') +
    `</nav><div class="wb-insp-grid" data-insp-grid></div>` +
    `<dialog class="wb-modal wb-insp-dialog" data-insp-dialog aria-labelledby="inspDialogTitle"></dialog></section>`
  );

  const pane = document.querySelector('[data-inspirations-pane]');
  const grid = pane.querySelector('[data-insp-grid]');
  const favToggle = pane.querySelector('[data-insp-fav-filter]');
  const favCount = pane.querySelector('[data-insp-fav-count]');
  const dialog = pane.querySelector('[data-insp-dialog]');

  async function saveFavorites() {
    favCount.textContent = String(favorites.size);
    try { await ctx.api('/v1/settings', { method: 'PATCH', body: { favoriteInspirations: [...favorites] } }); } catch {}
  }

  function renderGrid() {
    favCount.textContent = String(favorites.size);
    favToggle.setAttribute('aria-pressed', String(onlyFav));
    for (const btn of pane.querySelectorAll('[data-insp-cat]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.inspCat === activeCat));
    }
    const q = query.trim().toLowerCase();
    const list = INSPIRATION_ITEMS.filter(item => {
      if (onlyFav && !favorites.has(item.id)) return false;
      if (activeCat !== '全部' && item.category !== activeCat) return false;
      if (q && ![item.title, item.category, item.prompt, item.tag].join(' ').toLowerCase().includes(q)) return false;
      return true;
    });
    grid.innerHTML = list.length ? list.map(item => {
      const faved = favorites.has(item.id);
      return `<article class="wb-insp-card" data-insp-id="${h(item.id)}">` +
        `<button type="button" class="wb-insp-cover" data-open-insp="${h(item.id)}" aria-label="预览 ${h(item.title)}">${coverArtSvg(item.art, item.tag)}</button>` +
        `<div class="wb-insp-body"><button type="button" class="wb-insp-title" data-open-insp="${h(item.id)}">${h(item.title)}</button>` +
        `<div class="wb-insp-meta"><span class="wb-insp-source"><i aria-hidden="true"></i>寰球 AI 官方灵感</span>` +
        `<button type="button" class="wb-insp-star${faved ? ' is-faved' : ''}" data-toggle-fav="${h(item.id)}" aria-pressed="${faved}" aria-label="${faved ? '取消收藏' : '收藏'} ${h(item.title)}">${STAR_ICON}</button>` +
        `</div></div></article>`;
    }).join('') : `<div class="wb-project-empty">${onlyFav ? '还没有收藏灵感，点击卡片右下角星标即可收藏。' : '没有匹配的灵感模板。'}</div>`;
  }

  function openPreview(id) {
    const item = INSPIRATION_ITEMS.find(x => x.id === id);
    if (!item) return;
    previewId = id;
    const faved = favorites.has(id);
    dialog.innerHTML = `<div class="wb-modal-card wb-insp-modal-card">` +
      `<div class="wb-modal-head"><div><span class="wb-insp-tag">${h(item.category)}</span><h3 id="inspDialogTitle">${h(item.title)}</h3></div>` +
      `<button type="button" class="wb-modal-close" data-close-insp aria-label="关闭">&times;</button></div>` +
      `<div class="wb-insp-preview-art">${coverArtSvg(item.art, item.tag)}</div>` +
      `<div class="wb-insp-prompt-box"><div class="wb-insp-prompt-label">推荐指令模板</div><p>${h(item.prompt)}</p></div>` +
      `<div class="wb-modal-actions">` +
      `<button type="button" class="smallbtn" data-toggle-fav-dialog="${h(id)}">${faved ? '已收藏' : '加入收藏'}</button>` +
      `<button type="button" class="btn btn-primary" data-use-insp="${h(id)}">立即使用</button></div></div>`;
    dialog.showModal();
  }

  pane.querySelector('[data-insp-search]').addEventListener('input', e => { query = e.target.value; renderGrid(); });
  favToggle.addEventListener('click', () => { onlyFav = !onlyFav; renderGrid(); });
  pane.querySelector('.wb-insp-cats').addEventListener('click', e => {
    const btn = e.target.closest('[data-insp-cat]');
    if (!btn) return;
    activeCat = btn.dataset.inspCat;
    renderGrid();
  });
  grid.addEventListener('click', e => {
    const favBtn = e.target.closest('[data-toggle-fav]');
    if (favBtn) {
      const id = favBtn.dataset.toggleFav;
      if (favorites.has(id)) favorites.delete(id); else favorites.add(id);
      renderGrid();
      void saveFavorites();
      return;
    }
    const cardBtn = e.target.closest('[data-open-insp]');
    if (cardBtn) openPreview(cardBtn.dataset.openInsp);
  });
  dialog.addEventListener('click', e => {
    if (e.target === dialog || e.target.closest('[data-close-insp]')) { dialog.close(); return; }
    const favDlg = e.target.closest('[data-toggle-fav-dialog]');
    if (favDlg) {
      const id = favDlg.dataset.toggleFavDialog;
      if (favorites.has(id)) favorites.delete(id); else favorites.add(id);
      renderGrid();
      openPreview(id);
      void saveFavorites();
      return;
    }
    const useBtn = e.target.closest('[data-use-insp]');
    if (useBtn) {
      const item = INSPIRATION_ITEMS.find(x => x.id === (useBtn.dataset.useInsp || previewId));
      if (!item) return;
      try { sessionStorage.setItem('fai:pending-prompt', item.prompt); } catch {}
      dialog.close();
      ctx.go('chat/new');
    }
  });

  renderGrid();
}
