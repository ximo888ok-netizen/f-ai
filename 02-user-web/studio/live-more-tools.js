import { h } from './live-ui.js';
import { BY_ID, DEFAULT_MENU, iconSvg, normalizeMenu } from './live-more-tools-meta.js';

export function bindMoreToolsMenu(navList, onRouteAction) {
  let menu = normalizeMenu(null);
  let activeNavState = 'desk';
  let currentCtx = null;
  let loadedAccount = '';
  let closeTimer = 0;
  let openedByHoverAt = 0;

  let flyout = document.getElementById('moreToolsFlyout');
  if (!flyout) {
    flyout = document.createElement('div');
    flyout.id = 'moreToolsFlyout';
    flyout.className = 'more-tools-flyout';
    flyout.setAttribute('role', 'menu');
    flyout.hidden = true;
    document.body.append(flyout);
  }

  let dialog = document.getElementById('customMenuDialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'customMenuDialog';
    dialog.className = 'custom-menu-dialog';
    dialog.setAttribute('aria-labelledby', 'customMenuTitle');
    document.body.append(dialog);
  }

  const triggerBtn = () => navList.querySelector('.more-tools-trigger');
  const cacheKey = id => 'fai:sidebar-menu:' + (id || 'guest');

  function readLocal(id) {
    try { return JSON.parse(localStorage.getItem(cacheKey(id)) || 'null'); } catch { return null; }
  }

  function writeLocal(id, value) {
    try { localStorage.setItem(cacheKey(id), JSON.stringify(value)); } catch {}
  }

  function renderSidebar() {
    const trigger = triggerBtn();
    const frag = document.createDocumentFragment();
    for (const id of menu.primary) {
      const item = BY_ID.get(id);
      const a = document.createElement('a');
      a.className = 'nav-item';
      a.dataset.nav = item.nav;
      a.href = item.href;
      a.innerHTML = iconSvg(item.icon) + `<span>${h(item.label)}</span>` + (item.pill ? `<span class="nav-pill">${h(item.pill)}</span>` : '');
      frag.append(a);
    }
    for (const old of navList.querySelectorAll('a.nav-item')) old.remove();
    if (trigger) navList.insertBefore(frag, trigger);
    else navList.append(frag);
    applyActiveState(activeNavState);
  }

  function renderFlyout() {
    const itemsHtml = menu.more.map(id => {
      const item = BY_ID.get(id);
      const isCurrent = (item.nav === 'workbench' ? 'desk' : item.nav) === activeNavState;
      return `<a class="more-flyout-item${isCurrent ? ' active' : ''}" role="menuitem" data-nav="${h(item.nav)}" href="${h(item.href)}">` +
        `${iconSvg(item.icon, 16)}<span class="more-flyout-label">${h(item.label)}</span>` +
        (item.badge ? `<span class="more-badge">${h(item.badge)}</span>` : '') +
        (item.pill ? `<span class="nav-pill">${h(item.pill)}</span>` : '') + '</a>';
    }).join('');
    flyout.innerHTML = (itemsHtml || '<div class="more-flyout-empty">暂无折叠菜单</div>') +
      '<div class="more-flyout-sep" role="separator"></div>' +
      '<button type="button" class="more-flyout-item more-flyout-custom" role="menuitem" data-open-custom-menu>' +
      `${iconSvg('sliders', 16)}<span class="more-flyout-label">自定义菜单</span></button>`;
  }

  function positionFlyout() {
    const trigger = triggerBtn();
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    flyout.style.visibility = 'hidden';
    flyout.hidden = false;
    const fh = flyout.offsetHeight || 200;
    const fw = flyout.offsetWidth || 204;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.right + 8;
    let top = rect.top - 4;
    if (left + fw > vw - 12) left = Math.max(12, rect.left);
    if (top + fh > vh - 12) top = Math.max(12, vh - fh - 12);
    flyout.style.left = Math.round(left) + 'px';
    flyout.style.top = Math.round(top) + 'px';
    flyout.style.visibility = '';
  }

  function openFlyout(byHover = false) {
    clearTimeout(closeTimer);
    if (byHover) openedByHoverAt = Date.now();
    renderFlyout();
    positionFlyout();
    triggerBtn()?.setAttribute('aria-expanded', 'true');
  }

  function scheduleClose(delay = 140) {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      flyout.hidden = true;
      triggerBtn()?.setAttribute('aria-expanded', 'false');
    }, delay);
  }

  function closeNow() {
    clearTimeout(closeTimer);
    flyout.hidden = true;
    triggerBtn()?.setAttribute('aria-expanded', 'false');
  }

  function applyActiveState(navState) {
    activeNavState = navState || '';
    const inMore = menu.more.some(id => (BY_ID.get(id).nav === 'workbench' ? 'desk' : BY_ID.get(id).nav) === activeNavState);
    for (const a of navList.querySelectorAll('a.nav-item')) {
      const current = (a.dataset.nav === 'workbench' ? 'desk' : a.dataset.nav) === activeNavState;
      a.classList.toggle('active', current);
      if (current) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    const trigger = triggerBtn();
    if (trigger) {
      trigger.classList.toggle('active', inMore);
      if (inMore) trigger.setAttribute('aria-current', 'page'); else trigger.removeAttribute('aria-current');
    }
    if (!flyout.hidden) renderFlyout();
  }

  async function persistMenu(next) {
    menu = normalizeMenu(next);
    renderSidebar();
    if (!flyout.hidden) renderFlyout();
    const accountId = currentCtx?.account?.id || '';
    writeLocal(accountId, menu);
    if (currentCtx?.api) {
      try { await currentCtx.api('/v1/settings', { method: 'PATCH', body: { sidebarMenu: menu } }); } catch {}
    }
  }

  function moveItem(dragId, targetGroup, targetIndex) {
    if (!dragId || dragId === 'chat' || !BY_ID.has(dragId)) return;
    const next = {
      primary: menu.primary.filter(id => id !== dragId),
      more: menu.more.filter(id => id !== dragId),
    };
    const dest = next[targetGroup];
    const minIndex = targetGroup === 'primary' ? 1 : 0;
    const idx = targetIndex == null || targetIndex < 0 ? dest.length : Math.max(minIndex, Math.min(targetIndex, dest.length));
    dest.splice(idx, 0, dragId);
    void persistMenu(next);
    if (dialog.open) renderDialog();
  }

  function renderDialog() {
    const renderRow = (id, group) => {
      const item = BY_ID.get(id);
      const locked = Boolean(item.fixed);
      return `<div class="custom-menu-row${locked ? ' is-fixed' : ''}" data-menu-id="${h(id)}" data-menu-group="${group}" draggable="${locked ? 'false' : 'true'}">` +
        `<span class="custom-menu-left">${iconSvg(item.icon, 16)}<span>${h(item.label)}</span>` +
        (item.badge ? `<span class="more-badge">${h(item.badge)}</span>` : '') + `</span>` +
        (locked ? '' : `<span class="custom-menu-grip" title="拖动调整顺序或分组" aria-label="拖动">${iconSvg('grip', 16)}</span>`) +
        '</div>';
    };
    dialog.innerHTML = `<div class="custom-menu-shell">` +
      `<div class="custom-menu-head"><h2 id="customMenuTitle">自定义菜单</h2>` +
      `<button type="button" class="custom-menu-close" data-close-custom-menu aria-label="关闭">&times;</button></div>` +
      `<div class="custom-menu-body">` +
      `<div class="custom-menu-section" data-drop-group="primary"><div class="custom-menu-heading">一级菜单</div>` +
      `<div class="custom-menu-list">${menu.primary.map(id => renderRow(id, 'primary')).join('')}</div></div>` +
      `<div class="custom-menu-section" data-drop-group="more"><div class="custom-menu-heading">更多工具</div>` +
      `<div class="custom-menu-list">${menu.more.map(id => renderRow(id, 'more')).join('')}</div></div>` +
      `</div><div class="custom-menu-foot">` +
      `<button type="button" class="smallbtn" data-reset-custom-menu>恢复默认</button>` +
      `<button type="button" class="btn btn-primary custom-menu-done" data-close-custom-menu>完成</button></div></div>`;
  }

  let dragId = '';
  dialog.addEventListener('click', event => {
    if (event.target === dialog || event.target.closest('[data-close-custom-menu]')) { dialog.close(); return; }
    if (event.target.closest('[data-reset-custom-menu]')) { void persistMenu(DEFAULT_MENU); renderDialog(); }
  });
  dialog.addEventListener('dragstart', event => {
    const row = event.target.closest('[data-menu-id]');
    if (!row || row.getAttribute('draggable') !== 'true') { event.preventDefault(); return; }
    dragId = row.dataset.menuId;
    row.classList.add('is-dragging');
    event.dataTransfer?.setData('text/plain', dragId);
  });
  dialog.addEventListener('dragend', () => {
    dragId = '';
    for (const el of dialog.querySelectorAll('.is-dragging,.is-drop-target')) el.classList.remove('is-dragging', 'is-drop-target');
  });
  dialog.addEventListener('dragover', event => {
    if (!dragId) return;
    const section = event.target.closest('[data-drop-group]');
    if (!section) return;
    event.preventDefault();
    for (const el of dialog.querySelectorAll('.is-drop-target')) el.classList.remove('is-drop-target');
    section.classList.add('is-drop-target');
  });
  dialog.addEventListener('drop', event => {
    if (!dragId) return;
    const section = event.target.closest('[data-drop-group]');
    if (!section) return;
    event.preventDefault();
    const group = section.dataset.dropGroup;
    const targetRow = event.target.closest('[data-menu-id]');
    let index = null;
    if (targetRow && targetRow.dataset.menuGroup === group) {
      index = menu[group].indexOf(targetRow.dataset.menuId);
      const box = targetRow.getBoundingClientRect();
      if (event.clientY > box.top + box.height / 2) index++;
    }
    moveItem(dragId, group, index);
  });

  const trigger = triggerBtn();
  if (trigger) {
    trigger.addEventListener('mouseenter', () => openFlyout(true));
    trigger.addEventListener('mouseleave', () => scheduleClose(150));
    trigger.addEventListener('focus', () => openFlyout(false));
    trigger.addEventListener('click', () => {
      if (!flyout.hidden && Date.now() - openedByHoverAt < 500) return;
      if (flyout.hidden) openFlyout(false); else closeNow();
    });
  }
  flyout.addEventListener('mouseenter', () => clearTimeout(closeTimer));
  flyout.addEventListener('mouseleave', () => scheduleClose(150));
  flyout.addEventListener('click', event => {
    if (event.target.closest('[data-open-custom-menu]')) {
      closeNow();
      renderDialog();
      dialog.showModal();
      return;
    }
    if (event.target.closest('a[href]')) {
      closeNow();
      onRouteAction?.();
    }
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !flyout.hidden) closeNow(); });
  document.addEventListener('pointerdown', event => {
    if (!flyout.hidden && !flyout.contains(event.target) && !triggerBtn()?.contains(event.target)) closeNow();
  });

  renderSidebar();

  return {
    sync(navState, ctx) {
      currentCtx = ctx?.account ? ctx : null;
      applyActiveState(navState);
      if (ctx?.account && loadedAccount !== ctx.account.id) {
        loadedAccount = ctx.account.id;
        const cached = readLocal(loadedAccount);
        if (cached) { menu = normalizeMenu(cached); renderSidebar(); }
        ctx.api('/v1/settings').then(({ preferences }) => {
          if (!ctx.active() || loadedAccount !== ctx.account.id) return;
          if (preferences?.sidebarMenu) {
            menu = normalizeMenu(preferences.sidebarMenu);
            writeLocal(loadedAccount, menu);
            renderSidebar();
          }
        }).catch(() => {});
      } else if (!ctx?.account) {
        loadedAccount = '';
      }
    },
    close: closeNow,
  };
}
