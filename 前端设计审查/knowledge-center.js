import { date, dividedMenu, h, path } from './live-ui.js';
import { studioIcon as icon } from './studio-icons.js';
import { bindPopover } from './live-popover.js';
import { createBaseForm, uploadDocumentForm, saveKnowledgeDocument } from './knowledge-forms.js';

const endpoint = '/v1/knowledge/bases';
const baseRoute = id => 'resources/' + path(id);
const anchor = (route, label) => '<a href="#' + h(route) + '">' + h(label) + '</a>';
const iconButton = (label, name, attrs) => '<button type="button" class="kb-icon" title="' + h(label) +
  '" aria-label="' + h(label) + '" ' + attrs + '>' + icon(name) + '</button>';

function menu(id, label, items) {
  return iconButton(label, 'more', 'popovertarget="' + id + '"') +
    '<div class="kb-menu" id="' + id + '" popover="auto">' + items.join('') + '</div>';
}

function spaceGroup(ctx, spaces, kind) {
  const personal = kind === 'personal';
  const links = spaces.map(space => {
    const active = space.id === ctx.workspace.id;
    const name = personal ? '我的个人知识库' : space.name;
    const row = icon(personal ? 'book' : 'members') + '<span>' + h(name) + '</span>';
    return '<a class="kb-space" href="#resources/space/' + path(space.id) + '"' +
      (active ? ' aria-current="page"' : '') + '>' + row + '</a>';
  });
  return '<section><h3>' + (personal ? '个人空间' : kind === 'agent' ? '代理空间' : '企业空间') + '</h3>' +
    (links.length ? dividedMenu(links) : '<p class="kb-no-space">' + (personal ? '暂无个人空间' : '尚未加入企业') + '</p>') + '</section>';
}

function documentsView(base, docs, canCreate, gridView) {
  if (!docs.length) return '<div class="kb-empty">' + icon('document') + '<p>' +
    (base ? '暂无内容' : canCreate ? '尚未创建知识库' : '暂无已授权的知识库') + '</p></div>';
  return '<ul class="kb-docs" data-kb-docs data-view="' + (gridView ? 'grid' : 'list') + '">' +
    docs.map(doc => '<li><a href="#' + baseRoute(base.id) + '/' + path(doc.id) + '">' + icon('document') +
      '<span><strong>' + h(doc.name) + '</strong>' + (doc.category ? '<small>' + h(doc.category) + '</small>' : '') +
      '</span><time datetime="' + h(doc.createdAt) + '">' + h(date(doc.createdAt)) + '</time></a></li>').join('') + '</ul>';
}

export async function knowledgeCenter(ctx) {
  const [requested, spaceId] = ctx.args;
  if (requested === 'space' && spaceId !== ctx.workspace.id) {
    await ctx.switchWorkspace(spaceId);
    return;
  }
  const [bases,bookmarks] = await Promise.all([ctx.all(endpoint),ctx.api('/v1/resources/knowledge-bookmarks')]);
  const selectedId=requested==='space'?ctx.args[2]:requested;
  const base = selectedId ? bases.find(item=>item.id===selectedId) : bases[0];
  if (selectedId && !base) throw new Error('当前工作区无法访问这个知识库。');
  const docsUrl = base && endpoint + '/' + path(base.id) + '/documents';
  const docs = docsUrl ? await ctx.all(docsUrl) : [];
  if (!ctx.active()) return;

  const personal = ctx.workspace.kind === 'personal';
  const title = base?.name ?? (personal ? '个人知识库' : ctx.enterprise ? '企业知识库' : ctx.workspace.name);
  const topMenu = [anchor('resources/directory', '资料库'), anchor('resources/manage/search', '检索知识库'), anchor('resources/web', '联网检索'),
    anchor('resources/memory/personal', '个人记忆')];
  if (ctx.enterprise) topMenu.push(anchor('resources/memory/enterprise', '企业记忆'));
  topMenu.push(anchor('resources/manage', '知识库管理'));
  if (ctx.manager) topMenu.unshift('<button type="button" data-kb-add="base">新建知识库</button>');
  const actions = [];
  if (ctx.manager) actions.push(iconButton(base ? '添加文档' : '新建知识库', 'plus', 'data-kb-add="' + (base ? 'doc' : 'base') + '"'));
  if (base) {
    const route = baseRoute(base.id);
    const links = [anchor(route + '/categories', '文档分类'), anchor('resources/manage/search/' + path(base.id), '检索文档'),
      '<button type="button" data-kb-bookmark>'+ (bookmarks.items.some(item=>item.id===base.id)?'取消收藏知识库':'收藏知识库')+'</button>',
      '<button type="button" data-kb-copy>复制知识库链接</button>'];
    if (ctx.manager) links.push(anchor(route + '/manage', ctx.enterprise ? '库设置与授权' : '库设置'));
    actions.push(menu('kb-library-menu', '知识库操作', links),
      '<a class="primary kb-to-task" href="#chat/new/knowledge/' + path(base.id) + '">' + icon('tasks') + '添加到任务</a>');
  }
  const spaces = ['personal', 'enterprise', ...(ctx.workspaces.some(s => s.kind === 'agent') ? ['agent'] : [])]
    .map(kind => spaceGroup(ctx, ctx.workspaces.filter(s => s.kind === kind), kind)).join('');
  const libraries = bases.length ? '<nav class="kb-libraries" aria-label="空间内知识库">' +
    dividedMenu(bases.map(entry => '<a class="smallbtn" href="#' + baseRoute(entry.id) + '"' +
      (entry.id === base?.id ? ' aria-current="page"' : '') + '>' + h(entry.name) + '</a>')) + '</nav>' : '';
  let gridView = false;
  try { gridView = sessionStorage.getItem('fai.knowledge.view') === 'grid'; } catch {}
  const viewSwitch = '<div class="kb-views" role="group" aria-label="文档视图">' +
    iconButton('列表视图', 'lines', 'data-kb-view="list" aria-pressed="' + !gridView + '"') +
    iconButton('网格视图', 'features', 'data-kb-view="grid" aria-pressed="' + gridView + '"') + '</div>';
  ctx.html('<section class="card kb-center" aria-label="知识库中心"><header class="kb-top"><h1>知识库中心</h1>' +
    '<div class="live-row">' + anchor('resources/directory', '浏览资料库') + menu('kb-global-menu', '知识库中心操作', topMenu) + '</div></header><div class="kb-layout"><nav class="kb-rail" aria-label="知识库空间">' +
    spaces + '</nav><section class="kb-content">' + libraries + '<header class="kb-summary"><div class="kb-mark">' + icon('book') +
    '</div><div class="kb-title"><h2>' + h(title) + '</h2><p>' +
    (ctx.enterprise ? h(ctx.workspace.name) + ' · 仅已授权的成员可见' : personal ? '个人空间 · 仅你自己可见' : h(ctx.workspace.name)) +
    '</p></div><div class="kb-actions">' + actions.join('') + '</div></header>' +
    '<div class="kb-collection"><h3>所有知识</h3>' + viewSwitch + '</div>' + documentsView(base, docs, ctx.manager, gridView) +
    '</section></div><dialog class="kb-dialog" aria-labelledby="kb-dialog-title"></dialog></section>');
  const root = document.querySelector('.kb-center');
  if (base) {
    ctx.click('kb-bookmark',async()=>{
      await ctx.api('/v1/resources/knowledge-bookmarks/'+path(base.id),{method:'PUT',body:{favorite:!bookmarks.items.some(item=>item.id===base.id)}});
      ctx.reload();
    });
    ctx.click('kb-copy',async()=>{
      const url=new URL(location.pathname,location.origin);url.hash='resources/space/'+path(ctx.workspace.id)+'/'+path(base.id);
      await navigator.clipboard.writeText(url.href);ctx.notify('已复制知识库链接。');
    });
  }
  for (const trigger of root.querySelectorAll('[popovertarget]')) {
    bindPopover(trigger, root.querySelector('#' + trigger.getAttribute('popovertarget')), { end: true, signal: ctx.signal });
  }
  ctx.click('kb-view', (view) => {
    const records = root.querySelector('[data-kb-docs]');
    if (records) records.dataset.view = view;
    for (const control of root.querySelectorAll('[data-kb-view]')) control.setAttribute('aria-pressed', String(control.dataset.kbView === view));
    try { sessionStorage.setItem('fai.knowledge.view', view); } catch {}
  });
  ctx.click('kb-add', async kind => {
    for (const popover of root.querySelectorAll(':popover-open')) popover.hidePopover();
    const upload = kind === 'doc';
    const products = upload ? await ctx.all('/v1/studio/products') : [];
    if (!ctx.active()) return;
    const dialog = root.querySelector('dialog');
    dialog.innerHTML = '<header><h2 id="kb-dialog-title">' + (upload ? '添加文档' : '新建知识库') +
      '</h2><button type="button" class="smallbtn" data-kb-close>关闭</button></header><p class="kb-dialog-scope">' +
      h(upload ? title : ctx.workspace.name) + '</p>' + (upload ? uploadDocumentForm(products) : createBaseForm());
    dialog.querySelector('[data-kb-close]').onclick = () => dialog.close();
    ctx.submit(upload ? 'add-doc' : 'new-base', async data => {
      if (upload) { await saveKnowledgeDocument(ctx, docsUrl, data); ctx.reload(); }
      else {
        const created = await ctx.api(endpoint, { method: 'POST', body: { name: data.get('name') } });
        ctx.go(baseRoute(created.id));
      }
    });
    dialog.showModal();
    dialog.querySelector('input[name=name]').focus();
  });
}
