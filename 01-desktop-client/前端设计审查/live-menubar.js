import { positionPopover } from './live-popover.js';
import { studioIcon } from './studio-icons.js';

const MENUS = {
  edit: [
    { label: '撤销', icon: 'undo', key: 'Z', action: 'undo' },
    { label: '重做', icon: 'redo', key: 'Y', action: 'redo' },
    { sep: true },
    { label: '剪切', icon: 'cut', key: 'X', action: 'cut' },
    { label: '复制', icon: 'copy', key: 'C', action: 'copy' },
    { label: '粘贴', icon: 'tasks', key: 'V', action: 'paste' },
    { label: '全选', icon: 'selectAll', key: 'A', action: 'selectAll' },
  ],
  window: [
    { label: '展开 / 收起侧栏', icon: 'desk', fn: () => document.getElementById('studioMenu')?.click() },
    { label: '回到工作台', icon: 'home', fn: () => { location.hash = '#home'; } },
    { label: '刷新页面', icon: 'refresh', fn: () => location.reload() },
    { sep: true },
    { label: '最小化', icon: 'minimize', fn: () => document.querySelector('[data-window-command="minimize"]')?.click() },
    { label: '最大化 / 还原', icon: 'maximize', fn: () => document.querySelector('[data-window-command="maximize"]')?.click() },
  ],
  help: [
    { label: '查找功能', icon: 'search', key: 'K', fn: () => document.querySelector('[data-find-navigation]')?.click() },
    { label: '意见反馈', icon: 'service', fn: () => { location.hash = '#settings/feedback'; } },
    { label: '服务诊断', icon: 'waveform', fn: () => { location.hash = '#settings/diagnostics'; } },
    { sep: true },
    { label: '关于寰球 AI', icon: 'info', fn: () => document.querySelector('.menubar [data-about]')?.click() },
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
    dropdown.setAttribute('popover', 'manual');
    document.body.append(dropdown);
  }

  const triggers = [...bar.querySelectorAll('[data-menubar-menu]')];
  const commandKey = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';
  let trigger, previousFocus;
  const close = () => {
    if (!trigger) return;
    trigger.setAttribute('aria-expanded', 'false');
    trigger = null;
    dropdown.hidePopover();
  };

  function openMenu(btn, focus = false) {
    if (!trigger) previousFocus = document.activeElement;
    trigger = btn;
    triggers.forEach(item => item.setAttribute('aria-expanded', String(item === btn)));
    dropdown.setAttribute('aria-label', btn.textContent);
    dropdown.innerHTML = MENUS[btn.dataset.menubarMenu].map((entry, idx) => entry.sep
      ? '<div class="menubar-sep" role="separator"></div>'
      : `<button type="button" class="menubar-option" role="menuitem" tabindex="-1" data-menubar-idx="${idx}">` +
        studioIcon(entry.icon) + `<span>${entry.label}</span>` +
        (entry.key ? `<kbd aria-hidden="true">${commandKey} ${entry.key}</kbd>` : '') + '</button>'
    ).join('');
    if (!dropdown.matches(':popover-open')) dropdown.showPopover();
    positionPopover(btn, dropdown, { preferBelow: true });
    if (focus) dropdown.querySelector('[role=menuitem]')?.focus({ preventScroll: true });
  }

  bar.addEventListener('pointerdown', event => {
    const focused = document.activeElement;
    if (event.button === 0 && event.target.closest('[data-menubar-menu]') &&
        (focused?.matches('input, textarea') || focused?.isContentEditable)) event.preventDefault();
  });
  bar.addEventListener('click', event => {
    const btn = event.target.closest('[data-menubar-menu]');
    if (!btn) return;
    if (trigger === btn) close();
    else openMenu(btn, event.detail === 0);
  });

  bar.addEventListener('mouseover', event => {
    if (!trigger) return;
    const btn = event.target.closest('[data-menubar-menu]');
    if (btn && btn !== trigger) openMenu(btn);
  });

  dropdown.addEventListener('click', event => {
    const opt = event.target.closest('[data-menubar-idx]');
    if (!opt || !trigger) return;
    const anchor = trigger;
    const entry = MENUS[anchor.dataset.menubarMenu][Number(opt.dataset.menubarIdx)];
    close();
    if (entry.fn) { anchor.focus({ preventScroll: true }); entry.fn(); }
    else if (entry.action) {
      previousFocus?.focus({ preventScroll: true });
      try { document.execCommand(entry.action); } catch {}
    }
  });

  document.addEventListener('keydown', event => {
    const anchor = trigger || event.target.closest?.('[data-menubar-menu]');
    if (!anchor) return;
    if (!trigger && event.key === 'ArrowDown') { event.preventDefault(); openMenu(anchor, true); return; }
    if (!trigger) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      close();
      anchor.focus({ preventScroll: true });
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const step = event.key === 'ArrowLeft' ? -1 : 1;
      openMenu(triggers[(triggers.indexOf(anchor) + step + triggers.length) % triggers.length], true);
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const items = [...dropdown.querySelectorAll('[role=menuitem]')];
      const index = items.indexOf(document.activeElement);
      const step = event.key === 'ArrowUp' ? -1 : 1;
      if (event.key === 'Home' || index < 0 && step > 0) items[0]?.focus();
      else if (event.key === 'End' || index < 0) items.at(-1)?.focus();
      else items[(index + step + items.length) % items.length]?.focus();
    }
  });
  document.addEventListener('pointerdown', event => {
    if (trigger && !dropdown.contains(event.target) && !bar.contains(event.target)) close();
  });
  window.addEventListener('resize', () => { if (trigger) positionPopover(trigger, dropdown, { preferBelow: true }); });

  return ctx => {
    if (findPill) findPill.hidden = !ctx?.account;
    close();
  };
}
