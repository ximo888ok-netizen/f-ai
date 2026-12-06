import { h } from './live-ui.js';
import { studioIcon } from './studio-icons.js';

// Sections contain real hash destinations. Each row is a semantic group in the same tab strip.
export const workbenchMenu = {
  work: [[['chat', '新建任务'], ['home', '工作台']]],
  records: [
    [['tasks', '任务记录'], ['drafts', '商品草稿'], ['copy-drafts', '文案草稿']],
    [['library', 'AI资产'], ['assets', '工作区素材'], ['resources', '知识库'], ['products', '商品档案'], ['shops', '店铺档案'], ['projects', '我的项目']],
    [['inbox', '消息中心'], ['rights', '权利通知']],
  ],
  tools: [
    [['capabilities', '能力中心'], ['skills', '技能运行'], ['inspirations', '灵感']],
    [['create', '创作台'], ['models', '模型对话'], ['media', '媒体处理'], ['psd', '分层设计']],
    [['schedules', '定时任务'], ['roi', '收益测算'], ['cloud-assets', '网盘备份'], ['feishu', '飞书消息']],
  ],
};

export const platformMenu = {
  work: [[['overview', '平台总览']]],
  records: [[['customers', '客户目录'], ['accounts', '平台账号']]],
};

export const workbenchRestricted = new Set(['commerce', 'manager', 'feishu']);
export function workbenchTab(route, args = []) {
  if (['desk', 'customer', 'commerce', 'copy-review'].includes(route)) return 'home';
  if (route === 'library' && args[0] === 'experts') return 'capabilities';
  return route;
}

const categories = { work: ['工作区', 'desk'], records: ['资产记录', 'data'], tools: ['工具扩展', 'capabilities'] };

export function groupedLinks(rows, className = '') {
  return rows.filter(row => row.length).map(row => '<span class="menu-segment">' +
    row.map(([route, label]) => '<a class="' + className + '" href="#' + h(route) + '">' + h(label) + '</a>').join('') +
    '</span>').join('');
}

function selectLink(link, selected) {
  link.classList.toggle('active', selected);
  if (selected) link.setAttribute('aria-current', 'page');
  else link.removeAttribute('aria-current');
}

export function bindSectionMenu(primary, tabs, sections) {
  primary.innerHTML = Object.entries(sections).map(([id, rows]) => {
    const [label, icon] = categories[id];
    return '<a class="navitem nav-item" data-nav="' + id + '" href="#' + rows[0][0][0] + '">' +
      studioIcon(icon) + '<span>' + label + '</span></a>';
  }).join('');
  let previous;
  return (route, allowed = () => true) => {
    const selected = Object.keys(sections).find(id => sections[id].some(row => row.some(([key]) => key === route && allowed(key))));
    for (const link of primary.querySelectorAll('a')) selectLink(link, selected === link.dataset.nav);
    tabs.hidden = !selected;
    if (!selected) return;
    tabs.setAttribute('aria-label', categories[selected][0] + '页面');
    const html = groupedLinks(sections[selected].map(row => row.filter(([key]) => allowed(key))), 'smallbtn');
    if (html !== previous) { tabs.innerHTML = html; previous = html; }
    for (const link of tabs.querySelectorAll('a')) selectLink(link, link.hash === '#' + route);
    const active = tabs.querySelector('[aria-current]');
    if (active && tabs.clientWidth && (active.offsetLeft < tabs.scrollLeft ||
      active.offsetLeft + active.offsetWidth > tabs.scrollLeft + tabs.clientWidth)) {
      tabs.scrollLeft = active.offsetLeft - (tabs.clientWidth - active.offsetWidth) / 2;
    }
  };
}

export function bindSettingsDrawer(panel) {
  for (const trigger of document.querySelectorAll('button.menu-settings[popovertarget="' + panel.id + '"]')) {
    if (!trigger.querySelector('.account-avatar')) trigger.insertAdjacentHTML('afterbegin', studioIcon('settings'));
  }
  panel.addEventListener('click', event => {
    const action = event.target.closest('a[href], [data-about], [data-theme-open], [data-sign-out], [data-account-logout], #merchantLogout');
    if (!action) return;
    panel.hidePopover();
    if (action.matches('[data-about], [data-theme-open]')) {
      // Let the dialog remember a visible opener before its button calls showModal().
      document.querySelector('button.menu-settings[popovertarget="' + panel.id + '"]:not([hidden])')?.focus({ preventScroll: true });
    }
  }, { capture: true });
  return () => { if (panel.matches(':popover-open')) panel.hidePopover(); };
}
