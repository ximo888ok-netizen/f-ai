const ICONS = {
  chat: '<path d="M12 5v14M5 12h14"/>',
  workbench: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  plugins: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  knowledge: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  experts: '<path d="M12 3l2.4 5 5.6.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.6-.8z"/>',
  projects: '<circle cx="12" cy="5.5" r="2.5"/><circle cx="6.5" cy="17" r="2.5"/><circle cx="17.5" cy="17" r="2.5"/><path d="M10.4 7.7 7.8 14.7M13.6 7.7l2.6 7M9 17h6"/>',
  schedules: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.8 2"/>',
  inspirations: '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.7 10.7c.7.6 1.2 1.4 1.3 2.3h4.8c.1-.9.6-1.7 1.3-2.3A6 6 0 0 0 12 3z"/>',
  sliders: '<path d="M4 7h8M16 7h4M12 5v4M4 17h4M12 17h8M8 15v4M4 12h10M18 12h2M14 10v4"/>',
  grip: '<circle cx="9" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="9" cy="18" r="1.2" fill="currentColor" stroke="none"/><circle cx="15" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
};

export const iconSvg = (name, size = 16) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;

export const MENU_ITEMS = [
  { id: 'chat', nav: 'chat', href: '#chat/new', label: '新建任务', icon: 'chat', fixed: true },
  { id: 'workbench', nav: 'workbench', href: '#home', label: '工作台', icon: 'workbench', pill: '电商' },
  { id: 'plugins', nav: 'plugins', href: '#library', label: 'AI资产', icon: 'plugins' },
  { id: 'knowledge', nav: 'knowledge', href: '#resources', label: '知识库', icon: 'knowledge' },
  { id: 'experts', nav: 'experts', href: '#capabilities', label: '能力中心', icon: 'experts' },
  { id: 'projects', nav: 'projects', href: '#projects', label: '项目', icon: 'projects', badge: 'BETA' },
  { id: 'schedules', nav: 'schedules', href: '#schedules', label: '定时任务', icon: 'schedules' },
  { id: 'inspirations', nav: 'inspirations', href: '#inspirations', label: '灵感', icon: 'inspirations' },
];

export const BY_ID = new Map(MENU_ITEMS.map(item => [item.id, item]));
export const DEFAULT_MENU = { primary: ['chat', 'workbench', 'plugins', 'knowledge', 'experts'], more: ['projects', 'schedules', 'inspirations'] };

export function normalizeMenu(raw) {
  const seen = new Set(['chat']);
  const primary = ['chat'];
  const more = [];
  for (const id of raw?.primary ?? DEFAULT_MENU.primary) {
    if (BY_ID.has(id) && !seen.has(id)) { seen.add(id); primary.push(id); }
  }
  for (const id of raw?.more ?? DEFAULT_MENU.more) {
    if (BY_ID.has(id) && !seen.has(id)) { seen.add(id); more.push(id); }
  }
  for (const id of DEFAULT_MENU.primary) if (!seen.has(id)) { seen.add(id); primary.push(id); }
  for (const id of DEFAULT_MENU.more) if (!seen.has(id)) { seen.add(id); more.push(id); }
  return { primary, more };
}
