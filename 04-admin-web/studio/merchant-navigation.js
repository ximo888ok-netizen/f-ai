import { h } from './live-ui.js';
import { platformNavItems } from './studio-nav-labels.js';

export const merchantGroups = [
  ['总览',['overview']],
  ['执行与用量',['activity','schedules']],
  ['店铺经营',['shops','products','commerce','roi','customer','feishu']],
  ['AI 能力',['features','models','library']],
  ['知识与内容',['knowledge','copy-review','draft-reviews','rights']],
  ['企业管理',['members','projects','credits','feedback','audit']],
  ['服务接入',['connections']],
];
const descriptions = {
  overview:'查看企业用量与待处理事项。',workbench:'查找前台功能、管理动作与数据范围。',
  activity:'查看允许汇总的执行记录与用量。',schedules:'查询企业计划与失败派发。',
  shops:'核对店铺档案与授权状态。',products:'维护企业商品、分类与导入导出记录。',
  commerce:'查询或登记经营台账。',roi:'根据输入的成本和销量进行收益测算。',
  customer:'处理授权店铺的客服会话与话术。',feishu:'查看渠道收信、回复和投递回执。',
  features:'设置企业功能的开放范围和试用成员。',models:'登记模型、检查接入与轮换企业凭据。',
  library:'管理企业专家、专家团与技能定义。',knowledge:'管理文本知识、分类与成员授权。',
  'copy-review':'维护平台文案规则并校验文案。','draft-reviews':'审核成员主动送审的文字与 SKU 快照。',
  rights:'核对并处理获授权的权利案件。',members:'邀请成员、调整角色或成员状态。',
  projects:'创建和归档企业项目，维护项目授权。',credits:'查询积分流水，设置成员额度。',
  feedback:'处理成员主动共享的反馈。',audit:'按动作筛选或导出企业管理记录。',
  connections:'查看和检查企业服务接入。'
};
export function resolveMerchantRoute(hash = '') {
  const [root, ...args] = hash.replace(/^#/, '').split('/');
  const page = root || 'overview';
  return {page, args, known: Object.hasOwn(descriptions, page)};
}

export function bindMerchantNavigation({menu, nav, drawer, workspaceSelect, pages}) {
  const pageSelect = document.querySelector('#merchantPage');
  const scope = document.querySelector('#merchantScopeLabel');
  const role = document.querySelector('#merchantRole');
  const context = document.querySelector('#merchantContextLine');
  const directory = document.querySelector('#merchantDirectoryLink');
  const platformPages = new Map(platformNavItems.map(([id,label]) => ['platform/' + id, label]));
  const roles = {owner:'企业所有者', admin:'企业管理员'};
  const label = id => platformPages.get(id) ?? pages[id]?.[0];

  function setVisible(visible) {
    menu.hidden = context.hidden = !visible;
    for (const node of drawer.querySelectorAll('[data-authorized]')) node.hidden = !visible;
  }
  function hide() {
    setVisible(false);
    nav.replaceChildren();
    pageSelect.replaceChildren();
    workspaceSelect.replaceChildren();
    role.textContent = context.textContent = '';
  }
  pageSelect.addEventListener('change', () => {
    if (pageSelect.value) location.hash = pageSelect.value;
  });

  function update(workspaces, workspace, page, canUsePlatform, platform = false) {
    const groups = workspace ? [...merchantGroups] : [];
    if (canUsePlatform) groups.push(['平台管理', [...platformPages.keys()]]);
    const options = platform ? [new Option('平台范围', '')] : workspaces.map(w => new Option(w.name, w.id));
    workspaceSelect.replaceChildren(...options);
    workspaceSelect.disabled = platform || !workspace;
    workspaceSelect.value = platform ? '' : workspace?.id ?? '';
    scope.textContent = platform ? '作用范围' : '企业工作区';
    role.textContent = platform ? '平台操作者' : roles[workspace?.role] ?? '';
    setVisible(groups.length > 0);
    directory.hidden = !workspace;
    if (page === 'workbench') directory.setAttribute('aria-current', 'page');
    else directory.removeAttribute('aria-current');
    if (platform) context.textContent = ['平台管理', label(page)].filter(Boolean).join(' · ');
    else context.textContent = [workspace?.name, Object.hasOwn(descriptions,page) ? descriptions[page] : '请选择可用的后台页面。'].filter(Boolean).join(' · ');

    const links = [];
    const mobileGroups = [];
    nav.innerHTML = groups.map(([name, ids]) => {
      const group = document.createElement('optgroup');
      group.label = name;
      mobileGroups.push(group);
      const items = ids.map(id => {
        const title = label(id);
        const href = '#' + id;
        links.push([href, title]);
        group.append(new Option(title, id));
        return '<a href="' + h(href) + '"' + (id === page ? ' aria-current="page"' : '') + '>' + h(title) + '</a>';
      });
      return '<details name="merchant-domain" class="merchant-domain"' + (ids.includes(page) ? ' open' : '') +
        '><summary>' + h(name) + '</summary><div role="group" aria-label="' + h(name) + '">' + items.join('') + '</div></details>';
    }).join('');
    pageSelect.replaceChildren(...mobileGroups);
    if (workspace) {
      pageSelect.add(new Option(label('workbench'), 'workbench'));
      links.push(['#workbench', label('workbench')]);
    }
    if (links.some(([href]) => href === '#' + page)) pageSelect.value = page;
    else {
      const prompt = new Option('选择后台页面', '');
      prompt.disabled = true;
      pageSelect.prepend(prompt);
      pageSelect.value = '';
    }
    return links;
  }
  return {hide, update};
}
