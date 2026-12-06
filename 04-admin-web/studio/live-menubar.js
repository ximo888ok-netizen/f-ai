const MENUS = {
  edit: [
    { label: '撤销', action: 'undo' },
    { label: '重做', action: 'redo' },
    { sep: true },
    { label: '剪切', action: 'cut' },
    { label: '复制', action: 'copy' },
    { label: '粘贴', action: 'paste' },
    { label: '全选', action: 'selectAll' },
  ],
  window: [
    { label: '展开 / 收起侧栏', fn: () => document.getElementById('studioMenu')?.click() },
    { label: '回到工作台', fn: () => { location.hash = '#home'; } },
    { label: '刷新页面', fn: () => location.reload() },
    { sep: true },
    { label: '最小化', fn: () => document.querySelector('[data-window-command="minimize"]')?.click() },
    { label: '最大化 / 还原', fn: () => document.querySelector('[data-window-command="maximize"]')?.click() },
  ],
  help: [
    { label: '查找功能 (Ctrl K)', fn: () => document.querySelector('[data-find-navigation]')?.click() },
    { label: '意见反馈', fn: () => { location.hash = '#settings/feedback'; } },
    { label: '服务诊断', fn: () => { location.hash = '#settings/diagnostics'; } },
    { sep: true },
    { label: '关于寰球 AI', fn: () => document.querySelector('.menubar [data-about]')?.click() },
  ],
};

export function bindTopMenubar() {
  const bar = document.querySelector('.titlebar .menubar');
  const findPill = document.querySelector('.titlebar [data-find-navigation]');
  if (!bar) return () => {};

  let dropdown = document.getElementById('menubarDropdown');
  if (!dropdown) {
    dropdown = document.createElement('div');
    dropdown.id = 'menubarDropdown';
    dropdown.className = 'menubar-dropdown';
    dropdown.setAttribute('role', 'menu');
    dropdown.hidden = true;
    document.body.append(dropdown);
  }

  let openKey = '';
  const close = () => {
    openKey = '';
    dropdown.hidden = true;
    for (const b of bar.querySelectorAll('[data-menubar-menu]')) b.setAttribute('aria-expanded', 'false');
  };

  function openMenu(btn) {
    const key = btn.dataset.menubarMenu;
    const items = MENUS[key];
    if (!items) return;
    openKey = key;
    for (const b of bar.querySelectorAll('[data-menubar-menu]')) b.setAttribute('aria-expanded', String(b === btn));
    dropdown.innerHTML = items.map((entry, idx) => entry.sep
      ? '<div class="menubar-sep" role="separator"></div>'
      : `<button type="button" class="menubar-option" role="menuitem" data-menubar-idx="${idx}">${entry.label}</button>`
    ).join('');
    const rect = btn.getBoundingClientRect();
    dropdown.style.left = Math.round(Math.max(8, rect.left)) + 'px';
    dropdown.style.top = Math.round(rect.bottom + 4) + 'px';
    dropdown.hidden = false;
  }

  bar.addEventListener('click', event => {
    const btn = event.target.closest('[data-menubar-menu]');
    if (!btn) return;
    if (openKey === btn.dataset.menubarMenu) close();
    else openMenu(btn);
  });

  bar.addEventListener('mouseover', event => {
    if (!openKey) return;
    const btn = event.target.closest('[data-menubar-menu]');
    if (btn && btn.dataset.menubarMenu !== openKey) openMenu(btn);
  });

  dropdown.addEventListener('click', event => {
    const opt = event.target.closest('[data-menubar-idx]');
    if (!opt || !openKey) return;
    const entry = MENUS[openKey]?.[Number(opt.dataset.menubarIdx)];
    close();
    if (!entry) return;
    if (entry.fn) entry.fn();
    else if (entry.action) {
      try { document.execCommand(entry.action); } catch {}
    }
  });

  document.addEventListener('keydown', event => { if (event.key === 'Escape' && openKey) close(); });
  document.addEventListener('pointerdown', event => {
    if (openKey && !dropdown.contains(event.target) && !bar.contains(event.target)) close();
  });

  return ctx => {
    if (findPill) findPill.hidden = !ctx?.account;
    close();
  };
}
