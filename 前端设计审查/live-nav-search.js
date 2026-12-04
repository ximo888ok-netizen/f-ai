import { studioIcon } from './studio-icons.js';
import { shortcutEnabled } from './live-settings-shortcuts.js';
import { dividedMenu, h } from './live-ui.js';

export const findNavigation = '<button type="button" class="smallbtn" data-find-navigation aria-haspopup="dialog">' + studioIcon('search') + '<span>查找功能</span><kbd aria-hidden="true">Ctrl K</kbd></button>';

function resultGroups(entries) {
  const groups = new Map();
  for (const item of entries) {
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group).push(item);
  }
  return [...groups].map(([group, items]) => '<section><h3>' + h(group) + '</h3><div class="live-row">' +
    dividedMenu(items.map(({ href, label }) => '<a class="smallbtn" href="' + h(href) + '">' + h(label) + '</a>')) + '</div></section>').join('');
}

export function bindNavigationSearch(nav, { current = () => null, pages = () => [] } = {}) {
  let dialog, input, results, status, index;
  let entries = [], additional = [], recent = [], loading = false, incomplete = false, requestId = 0;
  const usable = () => nav.querySelector('a[href^="#"]') && !nav.closest('[hidden]');

  function filter() {
    const query = input.value.trim();
    const matches = index ? index.navigationMatches(query ? [...entries, ...additional] : entries, query) : [];
    const shown = matches.slice(0, query ? 24 : 12);
    if (!shown.length && !loading) {
      const fallback = recent.length ? recent.map(item => ({ ...item, group:'最近使用的工具' })) :
        entries.filter(item => ['#tasks', '#activity'].includes(item.href)).map(item => ({ ...item, group:'最近使用的工具' }));
      results.innerHTML = resultGroups(fallback);
    } else results.innerHTML = resultGroups(shown);
    const count = matches.length > shown.length ? '显示 ' + shown.length + ' 项，共 ' + matches.length + ' 项' : '共 ' + shown.length + ' 项';
    status.textContent = (shown.length ? count : loading ? '' : '没有匹配功能。') +
      (loading ? ' 正在读取工作区工具…' : incomplete ? ' 部分工作区工具暂时无法读取。' : '');
  }

  function createDialog() {
    dialog = document.createElement('dialog');
    dialog.id = 'navigationSearch';
    dialog.className = 'ui-dialog';
    dialog.setAttribute('aria-labelledby', 'nav-search-title');
    dialog.innerHTML = '<header class="ui-dialog-header"><h2 id="nav-search-title">查找功能</h2><form method="dialog"><button class="ui-icon-button" aria-label="关闭">×</button></form></header>' +
      '<div class="ui-dialog-body"><label>功能名称<input type="search" maxlength="80" placeholder="例如：主图、违禁词、积分"></label><nav aria-label="匹配的功能"></nav><p class="live-muted" role="status"></p></div>';
    document.body.append(dialog);
    input = dialog.querySelector('input');
    results = dialog.querySelector('nav');
    status = dialog.querySelector('[role=status]');
    input.addEventListener('input', filter);
    dialog.addEventListener('keydown', event => {
      if (event.isComposing) return;
      const links = [...results.querySelectorAll('a')];
      const position = links.indexOf(event.target);
      if (event.key === 'Enter' && event.target === input && links.length) {
        event.preventDefault();
        links[0].click();
      } else if ((event.target === input || position >= 0) && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        const next = event.key === 'ArrowDown' ? links[position + 1] : links[position - 1] ?? input;
        if (next && next !== event.target) {
          event.preventDefault();
          next.focus();
        }
      }
    });
    results.addEventListener('click', event => { if (event.target.closest('a')) dialog.close(); });
  }

  async function open() {
    if (!usable() || document.querySelector('dialog[open]')) return;
    if (!dialog) createDialog();
    const id = ++requestId;
    const ctx = current();
    loading = true;
    incomplete = false;
    entries = additional = recent = [];
    input.value = '';
    filter();
    dialog.showModal();
    input.focus();
    const active = () => id === requestId && dialog.open && (!ctx || ctx.active());
    try {
      index ??= await import('./live-nav-index.js');
      if (!active()) return;
      const registered = pages(ctx);
      const visible = [...nav.querySelectorAll('a[data-nav][href^="#"]')].filter(a => a.getClientRects().length);
      const links = new Map();
      for (const [href, label] of [...registered, ...visible.map(a => [a.getAttribute('href'), a.textContent.trim()])]) {
        const entry = links.get(href);
        if (entry && entry.label !== label) entry.keywords.push(label);
        else if (!entry) links.set(href, index.pageEntry(href, label));
      }
      entries = [...links.values()];
      filter();
      if (ctx) {
        const workspace = await index.loadWorkspaceSearch(ctx);
        if (!active()) return;
        additional = workspace.entries;
        recent = workspace.recent;
        incomplete = workspace.incomplete;
      }
    } catch {
      if (active()) incomplete = true;
    } finally {
      if (active()) {
        loading = false;
        // Leave a keyboard-selected result intact as workspace entries arrive.
        if (dialog.contains(document.activeElement) && !results.contains(document.activeElement)) filter();
      }
    }
  }

  document.addEventListener('click', event => { if (event.target.closest('[data-find-navigation]')) void open(); });
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'k' && usable() && !event.isComposing && shortcutEnabled(current(),'find')) {
      if (!document.querySelector('dialog[open]') || dialog?.open) { event.preventDefault(); void open(); }
    }
  });
  return () => { if (dialog?.open) dialog.close(); };
}
