import { action, date, field, form, h, heading, input, link, notice, panel, path } from './live-ui.js';
import { chooseProjectFolders, openProjectFolder, projectFolders, saveProjectFolders, supportsProjectFolders } from './live-project-folders.js';
import { bindProjectMenus, projectMenu, projectOrder, projectSorting } from './live-project-rail.js';

const base = '/v1/projects';
const nameInput = value => field('项目名称', input('name', 'required maxlength="120" value="' + h(value) + '"'));
const TEMPLATES = [
  { name: '产品需求全流程', desc: '从需求规划、PRD 到研发测试验收' },
  { name: '市场调研与竞品分析', desc: '深度调研、竞品拆解、报告评审' },
  { name: '团队知识库', desc: '持续沉淀 SOP、经验和 FAQ' },
  { name: '项目交付', desc: '管理客户需求、计划、风险和周报' },
];
const PROJECT_GLYPH = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5.5" r="2.5"/><circle cx="6.5" cy="17" r="2.5"/><circle cx="17.5" cy="17" r="2.5"/><path d="M10.4 7.7 7.8 14.7M13.6 7.7l2.6 7M9 17h6"/></svg>';
const SEARCH_GLYPH = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
const HERO_ART = '<svg class="wb-hero-art" viewBox="0 0 260 112" fill="none" aria-hidden="true">' +
  '<rect x="16" y="14" width="44" height="32" rx="6" stroke="currentColor" stroke-width="1.5"/>' +
  '<path d="M24 26h28M24 34h18" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
  '<circle cx="90" cy="48" r="14" stroke="currentColor" stroke-width="1.6"/>' +
  '<path d="M68 96c2-18 12-26 22-26s20 8 22 26" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
  '<circle cx="152" cy="56" r="17" stroke="currentColor" stroke-width="1.7"/>' +
  '<rect x="139" y="48" width="26" height="14" rx="7" fill="currentColor"/>' +
  '<circle cx="147" cy="55" r="2" fill="#2dd4bf"/><circle cx="157" cy="55" r="2" fill="#2dd4bf"/>' +
  '<path d="M130 96c3-16 11-24 22-24s19 8 22 24" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
  '<circle cx="212" cy="46" r="13" stroke="currentColor" stroke-width="1.6"/>' +
  '<path d="M192 96c2-17 10-24 20-24s18 7 20 24" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>' +
  '<rect x="198" y="12" width="38" height="24" rx="5" stroke="currentColor" stroke-width="1.4" stroke-dasharray="3 2"/>' +
  '<path d="M112 24h26l6 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

function renderProjectList(ctx, entries) {
  const canCreate = Boolean(ctx.manager);
  const cardsHtml = entries.length ? entries.map(p =>
    `<article class="wb-project-card" data-project-row="${h(p.id)}">` +
    `<a class="wb-project-main" href="#projects/${path(p.id)}">` +
    `<span class="wb-project-badge">${PROJECT_GLYPH}</span>` +
    `<span class="wb-project-copy"><strong>${h(p.name)}</strong>` +
    `<span>${p.archivedAt ? '已归档 · ' + h(date(p.archivedAt)) : '创建于 ' + h(date(p.createdAt))}</span></span></a>` +
    projectMenu(ctx, p) + '</article>'
  ).join('') : '<div class="wb-project-empty">暂无项目，点击上方「+ 新建项目」或从下方模版快速创建。</div>';

  const tplHtml = TEMPLATES.map(tpl =>
    `<button type="button" class="wb-template-card" data-use-template="${h(tpl.name)}">` +
    `<span class="wb-project-badge">${PROJECT_GLYPH}</span>` +
    `<span class="wb-project-copy"><strong>${h(tpl.name)}</strong><span>${h(tpl.desc)}</span></span></button>`
  ).join('');

  ctx.html(
    `<section class="wb-projects-page" data-project-pane>` +
    `<div class="wb-projects-hero"><div class="wb-projects-hero-copy"><h1>项目</h1><p>多人协同，打造超级团队</p>` +
    (canCreate ? `<button type="button" class="btn btn-primary wb-dark-cta" data-open-new-project>+ 新建项目</button>`
      : `<span class="wb-perm-tip">仅工作区管理员可新建项目</span>`) +
    `</div>${HERO_ART}</div>` +
    `<div class="wb-section-bar"><div class="wb-section-left"><h2>我的项目</h2>${projectSorting(ctx)}</div>` +
    `<label class="wb-search-pill">${SEARCH_GLYPH}<input type="search" data-project-search placeholder="搜索项目" aria-label="搜索项目"></label></div>` +
    `<div class="wb-projects-grid" data-project-grid>${cardsHtml}</div>` +
    `<div class="wb-section-bar wb-tpl-bar"><h2>从模版创建</h2></div>` +
    `<div class="wb-templates-grid">${tplHtml}</div>` +
    `<dialog class="wb-modal" data-new-project-dialog aria-labelledby="newProjectTitle">` +
    `<form method="dialog" class="wb-modal-card" data-new-project-form>` +
    `<div class="wb-modal-head"><h3 id="newProjectTitle">新建项目</h3>` +
    `<button type="button" class="wb-modal-close" data-close-new-project aria-label="关闭">&times;</button></div>` +
    `<label class="wb-modal-field"><span>项目名称</span><input name="name" required maxlength="120" placeholder="输入项目名称"></label>` +
    `<p class="wb-perm-tip" data-new-project-error hidden></p>` +
    `<div class="wb-modal-actions"><button type="button" class="smallbtn" data-close-new-project>取消</button>` +
    `<button type="submit" class="btn btn-primary">创建项目</button></div></form></dialog></section>`
  );
}

export async function projects(ctx) {
  const [id, view] = ctx.args, manage = ctx.manager && !ctx.enterprise;
  if (!id) {
    const entries = projectOrder(ctx, await ctx.all(base + '?state=all'));
    if (!ctx.active()) return;
    renderProjectList(ctx, entries);
    const pane = document.querySelector('[data-project-pane]');
    bindProjectMenus(ctx, pane);
    const search = pane.querySelector('[data-project-search]');
    search?.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase();
      for (const card of pane.querySelectorAll('[data-project-row]')) {
        const text = card.querySelector('.wb-project-copy')?.textContent.toLowerCase() || '';
        card.hidden = Boolean(q && !text.includes(q));
      }
    });
    const dlg = pane.querySelector('[data-new-project-dialog]');
    const formEl = pane.querySelector('[data-new-project-form]');
    const nameEl = formEl?.querySelector('[name=name]');
    const openCreate = preset => {
      if (!ctx.manager) { ctx.notify?.('仅工作区所有者或管理员可新建项目。', 'error'); return; }
      nameEl.value = preset || '';
      dlg.showModal();
      nameEl.focus();
    };
    pane.querySelector('[data-open-new-project]')?.addEventListener('click', () => openCreate(''));
    for (const tpl of pane.querySelectorAll('[data-use-template]')) {
      tpl.addEventListener('click', () => openCreate(tpl.dataset.useTemplate));
    }
    for (const close of pane.querySelectorAll('[data-close-new-project]')) {
      close.addEventListener('click', () => dlg.close());
    }
    formEl?.addEventListener('submit', async event => {
      event.preventDefault();
      const name = nameEl.value.trim();
      const errEl = pane.querySelector('[data-new-project-error]');
      const submitBtn = formEl.querySelector('button[type="submit"]');
      if (!name) return;
      errEl.hidden = true;
      submitBtn.disabled = true;
      try {
        const created = await ctx.api(base, { method: 'POST', body: { name } });
        dlg.close();
        ctx.go('projects/' + path(created.id));
      } catch (error) {
        errEl.textContent = error.message || '创建项目失败';
        errEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
      }
    });
    return;
  }

  const endpoint = base + '/' + path(id);
  const [project, handles] = await Promise.all([ctx.api(endpoint), projectFolders(ctx, id)]);
  if (!ctx.active()) return;
  let staged = [...handles], foldersChanged = false;
  const editing = view === 'folders', canPick = supportsProjectFolders(), editable = manage || canPick;
  const links = link('分组任务', 'tasks/project/' + path(id)) + link('定时任务', 'schedules/project/' + path(id)) +
    (project.archivedAt ? '' : link('新建任务', 'chat/new/project/' + path(id)) + link('新建定时任务', 'schedules/new/' + path(id)));
  const folderPanel = '<div data-folder-list></div>' + (canPick ? action('添加文件夹', 'add-project-folder') : notice('当前浏览器未开放本地文件夹选择。'));
  const settings = (manage ? nameInput(project.name) : '') + (editing ? folderPanel : '');
  ctx.html(heading(project.name, project.archivedAt ? '已归档 · ' + date(project.archivedAt) : '创建于 ' + date(project.createdAt)) +
    '<div class="record-actions">' + links + '</div>' +
    (editing ? panel('编辑分组', (editable ? form('rename', settings, '保存') + link('取消', 'projects/' + path(id)) : folderPanel)) :
      (manage ? panel('项目设置', form('rename', nameInput(project.name), '保存名称') +
        action(project.archivedAt ? '恢复项目' : '归档项目', 'project-state')) : '') +
      panel('本机文件夹', notice(handles.length ? handles.map(handle => handle.name).join('、') : '尚未关联文件夹。') +
        (handles.length ? action('打开文件夹', 'open-project-folder') : '') + link('编辑分组', 'projects/' + path(id) + '/folders'))) +
    link('返回项目清单', 'projects'));
  const renderFolders = () => {
    const container = document.querySelector('[data-folder-list]');
    if (!container) return;
    container.innerHTML = staged.length ? staged.map((dir, i) => '<div class="record-actions"><span>' + h(dir.name) + '</span>' +
      action('移除', 'unlink-folder', String(i)) + '</div>').join('') : notice('尚未关联文件夹。');
    ctx.click('unlink-folder', index => { staged.splice(Number(index), 1); foldersChanged = true; renderFolders(); });
  };
  renderFolders();
  ctx.click('open-project-folder', () => openProjectFolder(ctx, id));
  ctx.click('add-project-folder', async () => {
    const next = await chooseProjectFolders(staged);
    if (next !== staged) { staged = next; foldersChanged = true; renderFolders(); }
  });
  ctx.submit('rename', async data => {
    const renamed = manage && data.get('name') !== project.name;
    if (renamed) await ctx.api(endpoint, { method: 'PATCH', body: { name: data.get('name') } });
    if (foldersChanged) {
      try { await saveProjectFolders(ctx, id, staged); }
      catch (error) { throw new Error((renamed ? '项目名称已保存。' : '') + '本机文件夹未能保存。' + error.message); }
    }
    ctx.go('projects/' + path(id));
  });
  ctx.click('project-state', async () => {
    await ctx.api(endpoint, { method: 'PATCH', body: { state: project.archivedAt ? 'active' : 'archived' } });
    ctx.reload();
  });
}
