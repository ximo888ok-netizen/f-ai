import { date, dividedMenu, h, path, select, notice } from './live-ui.js';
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

function documentsView(base, docs, canCreate, gridView, skus) {
  if (!docs.length) return '<div class="kb-empty">' + icon('document') + '<p>' +
    (base ? '暂无内容' : canCreate ? '尚未创建知识库' : '暂无已授权的知识库') + '</p></div>';
  return '<ul class="kb-docs" data-kb-docs data-view="' + (gridView ? 'grid' : 'list') + '">' +
    docs.map(doc => '<li><a href="#' + baseRoute(base.id) + '/' + path(doc.id) + '">' + icon('document') +
      '<span><strong>' + h(doc.name) + '</strong>' + '<small>'+h([doc.category,doc.customerScope?.productId?(skus.get(doc.customerScope.productId)||'指定商品'):doc.customerScope?.general?'通用':'未授权客服',
        doc.expiresAt&&Date.parse(doc.expiresAt)<=Date.now()?'已过期':({draft:'草稿',pending:'待审核',published:'已发布',archived:'已归档'})[doc.publication],'v'+doc.revision].filter(Boolean).join(' · '))+'</small>' +
      '</span><time datetime="' + h(doc.updatedAt) + '">' + h(date(doc.updatedAt)) + '</time></a></li>').join('') + '</ul>';
}

export async function knowledgeCenter(ctx) {
  const [requested, spaceId] = ctx.args;
  if (requested === 'space' && spaceId !== ctx.workspace.id) {
    await ctx.switchWorkspace(spaceId);
    return;
  }
  const [bases,summary,bookmarks] = await Promise.all([ctx.all(endpoint),ctx.knowledgeSummary(),ctx.api('/v1/resources/knowledge-bookmarks').catch(error => {
    if (error.status === 404 || error.status === 501) return null;
    throw error;
  })]);
  const selectedId=requested==='space'?ctx.args[2]:requested;
  const base = selectedId ? bases.find(item=>item.id===selectedId) : bases[0];
  if (selectedId && !base) throw new Error('当前工作区无法访问这个知识库。');
  const docsUrl = base && endpoint + '/' + path(base.id) + '/documents';
  const [docs,products]=await Promise.all([docsUrl?ctx.all(docsUrl):[],ctx.all('/v1/studio/products').catch(()=>[])]);
  const skus=new Map(products.map(p=>[p.id,p.sku]));
  const purposes={general:'通用',creation:'创作',customer:'客服'};
  const stats=summary.week;
  const searchMode=summary.retrieval==='hybrid'?'语义 + 关键词':summary.retrieval==='fallback'?'语义暂不可用 · 关键词检索':'关键词检索';
  const progress=summary.chunks>0?' · 索引 '+summary.indexed+'/'+summary.chunks:'';
  const managerLink=base&&ctx.manager?'<a class="smallbtn" href="#'+baseRoute(base.id)+'/manage" data-kb-bench>检索验收</a>':'';
  const shelf='<section class="kc-search" aria-label="云端知识检索"><form data-form="cloud-search">'+
    '<input name="query" type="search" required maxlength="160" aria-label="检索云端知识" placeholder="搜索文档标题或直接提问，例如「可以退吗」">'+
    select('scope',[['','全部已授权库'],...bases.map(b=>[b.id,b.name])],'','aria-label="知识库范围"')+
    (products.length?select('product',[['','全部商品'],...products.map(p=>[p.id,p.sku+' · '+p.name])],'','aria-label="筛选商品"'):'')+
    '<button class="primary">检索</button></form>'+
    '<div class="kc-stats"><span>云端已连接</span><span data-kc-mode>'+h(searchMode+progress)+'</span><span>'+summary.bases+' 个库 · '+summary.documents+' 份有效文档</span>'+
    (stats?'<span>待审 '+summary.pending+' · 过期 '+summary.expired+'</span><span data-stats>近 7 天检索 '+stats.queries+' 次 · 未命中 '+stats.misses+' · 冲突 '+stats.conflicts+'</span>':'')+'</div>'+
    '<div data-cloud-hits aria-live="polite"></div></section>';

  if (!ctx.active()) return;

  const personal = ctx.workspace.kind === 'personal';
  const title = base?.name ?? (personal ? '个人知识库' : ctx.enterprise ? '企业知识库' : ctx.workspace.name);
  const topMenu = [anchor('resources/directory', '资料库'), anchor('resources/manage/search', '检索知识库'), anchor('resources/web', '联网检索'),
    anchor('resources/memory/personal', '个人记忆')];
  if (ctx.enterprise) topMenu.push(anchor('resources/memory/enterprise', '企业记忆'));
  topMenu.push(anchor('resources/manage', '知识库管理'));
  if (ctx.manager) topMenu.unshift('<button type="button" data-kb-add="base">新建知识库</button>');
  const actions = [];
  if (ctx.manager) {
    actions.push('<button type="button" class="smallbtn" data-kb-add="base">新建库</button>');
    if(base)actions.push('<button type="button" class="smallbtn" data-kb-add="doc">添加文档</button>');
  }
  if (base) {
    const route = baseRoute(base.id);
    const links = [anchor(route + '/categories', '文档分类'), anchor('resources/manage/search/' + path(base.id), '检索文档'),
      ...(bookmarks ? ['<button type="button" data-kb-bookmark>'+ (bookmarks.items.some(item=>item.id===base.id)?'取消收藏知识库':'收藏知识库')+'</button>'] : []),
      '<button type="button" data-kb-copy>复制知识库链接</button>'];
    if (ctx.manager) links.push(anchor(route + '/manage', ctx.enterprise ? '库设置与授权' : '库设置'));
    actions.push(menu('kb-library-menu', '知识库操作', links),
      '<a class="primary kb-to-task" href="#chat/new/knowledge/' + path(base.id) + '">' + icon('tasks') + '添加到任务</a>');
  }
  const spaces = ['personal', 'enterprise', ...(ctx.workspaces.some(s => s.kind === 'agent') ? ['agent'] : [])]
    .map(kind => spaceGroup(ctx, ctx.workspaces.filter(s => s.kind === kind), kind)).join('');
  const libraries = bases.length ? '<nav class="kb-libraries" aria-label="空间内知识库">' +
    dividedMenu(bases.map(entry => '<a class="smallbtn" href="#' + baseRoute(entry.id) + '"' +
      (entry.id === base?.id ? ' aria-current="page"' : '') + '>' + h(entry.name) + '<small> · '+purposes[entry.purpose]+'</small></a>')) + '</nav>' : '';
  let gridView = false;
  try { gridView = sessionStorage.getItem('fai.knowledge.view') === 'grid'; } catch {}
  const viewSwitch = '<div class="kb-views" role="group" aria-label="文档视图">' +
    iconButton('列表视图', 'lines', 'data-kb-view="list" aria-pressed="' + !gridView + '"') +
    iconButton('网格视图', 'features', 'data-kb-view="grid" aria-pressed="' + gridView + '"') + '</div>';
  ctx.html('<section class="card kb-center" aria-label="知识库中心"><header class="kb-top"><h1>知识库中心</h1>' +
    '<div class="live-row">' + anchor('resources/directory', '浏览资料库') + menu('kb-global-menu', '知识库中心操作', topMenu) + '</div></header><div class="kb-layout"><nav class="kb-rail" aria-label="知识库空间">' +
    spaces + '</nav><section class="kb-content">' + shelf + libraries + '<header class="kb-summary"><div class="kb-mark">' + icon('book') +
    '</div><div class="kb-title"><h2>' + h(title) + '</h2><p>' +
    (ctx.enterprise ? h(ctx.workspace.name) + ' · 仅已授权的成员可见' : personal ? '个人空间 · 仅你自己可见' : h(ctx.workspace.name)) +
    '</p></div><div class="kb-actions">' + actions.join('') + '</div></header>' +
    '<div class="kb-collection"><h3>库内文档 · '+docs.length+'</h3>'+managerLink+'<a class="smallbtn" href="#industry/profiles">企业资料卡</a>' + viewSwitch + '</div>' + documentsView(base, docs, ctx.manager, gridView, skus) +
    '</section></div><dialog class="kb-dialog" aria-labelledby="kb-dialog-title"></dialog></section>');
  const root = document.querySelector('.kb-center');
  if(summary.retrieval && summary.retrieval!=='keyword' && (summary.retrieval==='fallback'||summary.indexed<summary.chunks)){
    let attempts=0;
    const refresh=async()=>{
      if(!ctx.active()||++attempts>6||!root.isConnected)return;
      try{
        const info=await ctx.api('/v1/knowledge/summary');
        if(!ctx.active()||!root.isConnected)return;
        root.querySelector('[data-kc-mode]').textContent=(info.retrieval==='hybrid'?'语义 + 关键词':'关键词检索')+' · 索引 '+info.indexed+'/'+info.chunks;
        if(info.retrieval==='hybrid'&&info.indexed===info.chunks)return;
      }catch{return;}
      setTimeout(refresh,6000);
    };
    setTimeout(refresh,6200);
  }
  const hits=root.querySelector('[data-cloud-hits]');
  ctx.submit('cloud-search',async data=>{
    const query=data.get('query').trim(),scope=data.get('scope'),productId=data.get('product');
    if(!query)return;
    hits.textContent='正在检索云端…';
    try {
      const result=await ctx.api('/v1/knowledge/search',{method:'POST',body:{query,limit:10,...(scope?{baseIds:[scope]}:{}),...(productId?{productId}:{})}});
      if(!ctx.active())return;
      if(result.method==='fallback')root.querySelector('[data-kc-mode]').textContent='本次使用关键词检索';
      if(result.method==='hybrid')root.querySelector('[data-kc-mode]').textContent='语义 + 关键词'+progress;
      if(stats){
        stats.queries++;if(!result.items.length)stats.misses++;if(result.conflict)stats.conflicts++;
        root.querySelector('[data-stats]').textContent='近 7 天检索 '+stats.queries+' 次 · 未命中 '+stats.misses+' · 冲突 '+stats.conflicts;
      }
      hits.innerHTML='<header><strong>'+result.items.length+' 条匹配</strong><button type="button" class="smallbtn">收起</button></header>'+
        (result.conflict?notice('文档规则存在冲突，请核对来源后再使用。'):'')+
        (result.items.length?result.items.map(row=>'<a href="#'+baseRoute(row.baseId)+'/'+path(row.documentId)+'"><strong>'+h(row.name)+'</strong><small>'+h(row.baseName)+' · v'+row.revision+' · '+(row.matchedBy==='title'?'标题':row.matchedBy==='semantic'?'语义相关 · 请核对原文':'正文')+'</small><p>'+h(row.snippet)+'</p></a>').join(''):notice('当前范围没有有效依据，请调整关键词、知识库或商品规格。'));
      hits.querySelector('button').onclick=()=>hits.replaceChildren();
    }catch(error){hits.textContent='云端检索未完成，请检查连接与授权后重试。';throw error;}
  });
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
    const uploadProducts = upload && !products.length ? await ctx.all('/v1/studio/products') : products;
    if (!ctx.active()) return;
    const dialog = root.querySelector('dialog');
    dialog.innerHTML = '<header><h2 id="kb-dialog-title">' + (upload ? '添加文档' : '新建知识库') +
      '</h2><button type="button" class="smallbtn" data-kb-close>关闭</button></header><p class="kb-dialog-scope">' +
      h(upload ? title : ctx.workspace.name) + '</p>' + (upload ? uploadDocumentForm(uploadProducts,base.reviewRequired) : createBaseForm());
    dialog.querySelector('[data-kb-close]').onclick = () => dialog.close();
    ctx.submit(upload ? 'add-doc' : 'new-base', async data => {
      if (upload) { if(await saveKnowledgeDocument(ctx, docsUrl, data))ctx.reload(); }
      else {
        const created = await ctx.api(endpoint, { method: 'POST', body: { name: data.get('name'),purpose:data.get('purpose') } });
        ctx.go(baseRoute(created.id));
      }
    });
    dialog.showModal();
    dialog.querySelector('input[name=name]').focus();
  });
}
