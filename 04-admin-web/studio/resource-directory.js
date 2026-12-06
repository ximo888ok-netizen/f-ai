import { action, confirmDialog, date, field, form, h, input, link, path, retryKey, select } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { resourceDetail } from './resource-detail.js';

const base = 'resources/directory';
const endpoint = '/v1/resources';
const tabs = {mine:'我的资料',recent:'最近访问',shared:'与我共享',favorites:'我的收藏'};
const types = {folder:'文件夹',link:'网页链接',docx:'Word 文档',xlsx:'Excel 表格',pptx:'PPT 幻灯片',md:'Markdown 文档',html:'HTML 网页',csv:'CSV 表格',pdf:'PDF',txt:'文本',png:'PNG 图片',jpg:'JPG 图片',mp4:'MP4 视频'};
const templates = ['docx','xlsx','pptx','md','html','csv'];
const pageSize = 30;

function editor() {
  const options = [['folder','文件夹'],['link','网页链接'],['upload','上传本地文件'],...templates.map(key=>[key,types[key]])];
  return '<dialog class="kb-dialog" aria-labelledby="resource-dialog-title"><header><h2 id="resource-dialog-title">新建资料</h2>' +
    '<button type="button" class="smallbtn" data-close-resource>关闭</button></header>' +
    form('add-resource', field('类型', select('type',options)) + field('名称',input('name','required maxlength="200" autocomplete="off"')) +
    '<div data-source="link" hidden>' + field('链接地址',input('url','type="url" maxlength="2048" disabled placeholder="https://"')) + '</div>' +
    '<div data-source="upload" hidden>' + field('上传文件（最多 8 MiB）',input('file','type="file" disabled')) + '</div>','创建') + '</dialog>';
}
const tabIcons = {mine:'data',recent:'clock',shared:'members',favorites:'star'};
const shortDate = new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'});
function navigationLink(name,route,glyph,current=false) {
  return '<a href="#'+h(route)+'"'+(current?' aria-current="page"':'')+'>'+studioIcon(glyph)+h(name)+'</a>';
}
function viewButton(value,label,glyph) {
  return '<button type="button" data-layout="'+value+'" aria-label="'+label+'" title="'+label+'">'+studioIcon(glyph)+'</button>';
}
function renderCard(record,view) {
  const isFolder = record.kind==='folder';
  const route = base + (isFolder ? '/folder/' : '/item/') + path(record.id);
  const label = types[record.kind] || types[record.format] || record.format.toUpperCase();
  const stamp = view==='recent' ? record.openedAt : record.updatedAt;
  const glyph = isFolder?'data':record.kind==='link'?'connections':
    ({png:'image',jpg:'image',mp4:'video',xlsx:'operations',csv:'operations',pptx:'desk'}[record.format] || 'document');
  return '<article class="resource-row"><a href="#' + h(route) + '"><span class="resource-glyph" data-glyph="'+glyph+'">' +
    studioIcon(glyph) + '</span><span><strong>' + h(record.name) +
    '</strong><small>' + h(label) + (record.shared?' · 工作区共享':'') + '</small></span></a><span>' + h(record.ownerName) +
    '</span><time datetime="'+h(stamp)+'" title="'+h(date(stamp))+'">' + (stamp ? h(shortDate.format(new Date(stamp))) : '—') + '</time>' +
    '<button type="button" class="smallbtn" data-mark="' + h(record.id) + '" aria-pressed="' + record.favorite +
    '" aria-label="' + h((record.favorite?'取消收藏':'收藏')+' '+record.name) + '" title="'+(record.favorite?'取消收藏':'收藏')+'">' + studioIcon('star') + '</button></article>';
}

export async function resourceDirectory(ctx) {
  const [,section,id,sharedId] = ctx.args;
  if(section==='open' && ctx.workspace.id!==id) { await ctx.switchWorkspace(id); return; }
  if(section==='item' || section==='open') return resourceDetail(ctx,section==='open'?sharedId:id);
  const folderId = section==='folder'?id:null;
  const view = Object.hasOwn(tabs,section) ? section : 'mine';
  const folder = folderId ? await ctx.api(endpoint+'/'+path(folderId)) : null;
  if(folder && folder.kind!=='folder') throw new Error('找不到该文件夹。');
  if(folderId) await ctx.api(endpoint+'/'+path(folderId)+'/mark',{method:'PUT',body:{opened:true}});
  if(!ctx.active()) return;

  const key = 'fai.resources.view.'+ctx.account.id+'.'+ctx.workspace.id;
  let display = 'list', offset = 0, revision=0;
  try { if(localStorage.getItem(key)==='grid') display='grid'; } catch {}
  const nav = Object.entries(tabs).map(([value,name])=>navigationLink(name,base+'/'+value,tabIcons[value],value===view)).join('');
  ctx.html('<section class="resource-directory resource-browser"><div class="resource-rail"><div class="resource-rail-heading"><h2>资料库</h2>'+
    (!folder || folder.owned?'<button class="primary" type="button" data-create-resource>'+studioIcon('plus')+'新建资料</button>':'')+'</div>'+
    '<nav aria-label="资料导航"><div>'+nav+'</div><div>'+navigationLink('知识库','resources','book')+
    navigationLink('生成产物','library','document')+navigationLink('工作区素材','assets','image')+'</div></nav></div>'+
    '<section class="resource-content"><div class="resource-header"><h1>'+h(folder?.name || tabs[view])+'</h1>'+
    '<label class="resource-search">'+studioIcon('search')+'<input type="search" aria-label="搜索资料" placeholder="搜索资料名称" maxlength="160"></label></div>'+
    '<div class="resource-toolbar">'+
    select('kind',[['','全部类型'],...Object.entries(types)],'','aria-label="资料类型"')+
    select('sort',[['recent',view==='recent'?'最近访问':'最近更新'],['name','名称排序']],'','aria-label="资料排序"')+
    '<div class="resource-view-switch" role="group" aria-label="显示方式">'+viewButton('list','列表','lines')+viewButton('grid','网格','features')+'</div></div>'+
    (folder?link('上一级',base+(folder.parentId?'/folder/'+path(folder.parentId):'')):'')+
    (folder?.owned?'<details class="card live-panel"><summary>文件夹设置</summary>'+
      form('rename-folder',field('文件夹名称',input('name','required maxlength="200" value="'+h(folder.name)+'"')),'保存名称')+
      action('删除空文件夹','remove-folder')+'</details>':'')+
    (view==='favorites'?'<div class="live-row" data-knowledge-bookmarks></div>':'')+
    '<div class="resource-list-heading" aria-hidden="true"><span>名称</span><span>所有者</span><span>'+(view==='recent'?'访问时间':'更新时间')+'</span><span>收藏</span></div>'+
    '<div class="resource-collection" aria-label="资料结果"></div><div class="live-row" data-paging>'+
    action('上一页','resource-page','prev')+'<span role="status"></span>'+action('下一页','resource-page','next')+'</div>'+
    '</section>'+editor()+'</section>');
  const root=document.querySelector('.resource-directory'), list=root.querySelector('.resource-collection');
  const search=root.querySelector('input[type=search]'), kind=root.querySelector('[name=kind]'), order=root.querySelector('[name=sort]');
  const prev=root.querySelector('[data-resource-page=prev]'), next=root.querySelector('[data-resource-page=next]');
  let items=[];
  if(view==='favorites'){
    const marks=await ctx.api('/v1/resources/knowledge-bookmarks');
    if(!ctx.active())return;
    root.querySelector('[data-knowledge-bookmarks]').innerHTML=marks.items.map(b=>link(b.name,'resources/'+path(b.id))).join('');
  }
  function layout() {
    list.dataset.layout=display;
    root.querySelector('.resource-list-heading').hidden=display!=='list';
    for(const b of root.querySelectorAll('button[data-layout]')) b.setAttribute('aria-pressed',String(b.dataset.layout===display));
  }
  async function refresh() {
    const ticket=++revision;
    const query=new URLSearchParams({view,order:order.value,offset:String(offset),limit:String(pageSize+1)});
    if(folderId) query.set('parentId',folderId);
    if(search.value.trim()) query.set('q',search.value.trim());
    if(kind.value) query.set('type',kind.value);
    prev.disabled=next.disabled=true;
    list.setAttribute('aria-busy','true');
    try {
      const data=await ctx.api(endpoint+'?'+query);
      if(!ctx.active() || ticket!==revision)return;
      items=data.items.slice(0,pageSize);
      list.innerHTML=items.length?items.map(record=>renderCard(record,view)).join(''):
        '<div class="resource-empty" role="status">'+studioIcon(tabIcons[view])+'<p>此范围内没有符合条件的资料。</p></div>';
      prev.disabled=offset===0;next.disabled=data.items.length<=pageSize;
      root.querySelector('[data-paging] span').textContent='第 '+(1+offset/pageSize)+' 页';
      root.querySelector('[data-paging]').hidden=offset===0 && next.disabled;
    } catch(error) {
      if(!ctx.active() || ticket!==revision)return;
      items=[];list.innerHTML='<p role="alert">'+h(error.message)+'</p><button type="button" class="smallbtn" data-retry-list>重试</button>';
      root.querySelector('[data-paging] span').textContent='';
    } finally { if(ctx.active() && ticket===revision)list.removeAttribute('aria-busy'); }
  }
  layout();
  ctx.click('layout',value=>{display=value;try{localStorage.setItem(key,value);}catch{}layout();});
  let timer;
  search.oninput=()=>{offset=0;revision++;clearTimeout(timer);timer=setTimeout(refresh,150);};
  ctx.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
  kind.onchange=order.onchange=()=>{offset=0;void refresh();};
  prev.onclick=()=>{offset=Math.max(0,offset-pageSize);void refresh();};
  next.onclick=()=>{offset+=pageSize;void refresh();};
  list.onclick=async event=>{
    if(event.target.closest('[data-retry-list]')){await refresh();return;}
    const btn=event.target.closest('button[data-mark]');if(!btn || btn.disabled)return;
    const item=items.find(r=>r.id===btn.dataset.mark);if(!item)return;
    btn.disabled=true;
    try {await ctx.api(endpoint+'/'+path(item.id)+'/mark',{method:'PUT',body:{favorite:!item.favorite}});if(ctx.active())await refresh();}
    catch(error){if(ctx.active())ctx.notify(error.message,'error');} finally {btn.disabled=false;}
  };
  const dialog=root.querySelector('dialog'), f=dialog.querySelector('form');
  if(folder){
    ctx.submit('rename-folder',async data=>{
      await ctx.api(endpoint+'/'+path(folder.id),{method:'PATCH',body:{revision:folder.revision,name:data.get('name')}});ctx.reload();
    });
    ctx.click('remove-folder',async()=>{
      if(await confirmDialog('删除空文件夹','删除「'+folder.name+'」？','删除','取消',{focusCancel:true})){
        await ctx.api(endpoint+'/'+path(folder.id),{method:'DELETE'});ctx.go(base+(folder.parentId?'/folder/'+path(folder.parentId):''));
      }
    });
  }
  ctx.click('create-resource',()=>{dialog.showModal();f.elements.name.focus();});
  ctx.click('close-resource',()=>dialog.close());
  f.elements.type.onchange=()=>{
    for(const group of f.querySelectorAll('[data-source]')) {
      const selected=group.dataset.source===f.elements.type.value, control=group.querySelector('input');
      group.hidden=!selected;control.disabled=!selected;control.required=selected;
    }
  };
  f.elements.file.onchange=()=>{if(f.elements.file.files[0])f.elements.name.value=f.elements.file.files[0].name;};
  const createKey=retryKey();
  ctx.submit('add-resource',async data=>{
    const t=data.get('type');
    const body={name:data.get('name').trim(),kind:['folder','link'].includes(t)?t:'file',...(folderId&&{parentId:folderId})};
    if(t==='link')body.url=data.get('url');
    if(templates.includes(t))body.template=t;
    if(t==='upload'){
      const file=data.get('file');if(file.size>8*1024*1024)throw new Error('文件不能超过 8 MiB。');
      body.dataBase64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('读取文件失败。'));reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(file);});
    }
    const saved=await ctx.api(endpoint,{method:'POST',body:{...body,id:createKey(body)}});ctx.go(base+(t==='folder'?'/folder/':'/item/')+saved.id);
  });
  await refresh();
}
