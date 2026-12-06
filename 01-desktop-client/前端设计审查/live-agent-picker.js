import { studioIcon } from './studio-icons.js';
import { h } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { bindPopover } from './live-popover.js';
import { sourceChoices } from './live-agent-sources.js';

const categories = [
  ['modes','模式','sparkles'], ['experts','专家','members'], ['skills','技能','capabilities'],
  ['connections','连接器','connections'], ['context','上下文','data'],
];
const button = (attr, name, glyph, arrow = false) => '<button type="button" ' + attr + '>' +
  (glyph ? studioIcon(glyph) : '') + '<span>' + h(name) + '</span>' + (arrow ? studioIcon('chevron') : '') + '</button>';
const categoryButtons = prefs => button('data-category="files"', '@引用文件', 'paperclip', true) +
  '<hr class="composer-menu-sep">' +
  categories.filter(([key]) => key !== 'skills' || prefs?.chatSkillShortcuts !== false)
    .map(([key, name, glyph]) => button('data-category="' + key + '"', name, glyph, true)).join('');

export function contextPicker() {
  return '<button type="button" class="smallbtn composer-add" popovertarget="composer-context" aria-label="添加上下文">' + studioIcon('plus') + '</button>' +
    '<section id="composer-context" class="studio-popover composer-popover composer-plus-menu" popover aria-label="添加上下文">' +
    '<div class="popover-heading" hidden><strong>添加上下文</strong></div><div data-picker-body></div></section>' +
    '<input class="composer-file" type="file" accept="image/png,image/jpeg" hidden>' +
    '<input class="composer-text-file" type="file" accept=".txt,.md,.csv,.pdf,.docx,.xlsx" hidden>';
}

export function bindContextPicker(view, ctx, {onAdd, onImage, onUpload, onText, onMediaSkill}) {
  const trigger = view.querySelector('.composer-add'), panel = view.querySelector('#composer-context');
  const position = bindPopover(trigger, panel, {signal:ctx.signal});
  const headWrap = panel.querySelector('.popover-heading'), heading = panel.querySelector('strong'), body = panel.querySelector('[data-picker-body]');
  const file = view.querySelector('.composer-file'), local = view.querySelector('.composer-text-file');
  let entries = [], generation = 0, back;
  function home() {
    generation++;
    headWrap.hidden = true;
    heading.textContent = '添加上下文';
    body.innerHTML = categoryButtons(ctx.chatPreferences);
    back = undefined;
    position();
  }
  async function browse(category, title, parent) {
    const request = ++generation;
    entries = [];
    back = parent ? () => browse('files', '@引用文件') : undefined;
    headWrap.hidden = false;
    heading.textContent = title;
    const prefix = button('data-back', '返回');
    if (category === 'modes') {
      const modeSelect = view.querySelector('.agent-mode');
      const current = modeSelect?.value ?? 'act';
      const modes = [['act', '默认执行'], ['plan', '先做计划'], ['ask', '仅问答']];
      body.innerHTML = prefix + modes.map(([key, label]) =>
        '<button type="button" data-pick-mode="' + key + '" aria-pressed="' + (current === key) + '">' +
        studioIcon('sparkles') + '<span>' + h(label) + '</span>' + studioIcon('check') + '</button>'
      ).join('');
      body.querySelector('button').focus();
      position();
      return;
    }
    const extra = category === 'files' ?
      button('data-context-text', '引用本地文件', 'document') + button('data-context-upload','上传本地图片','image') +
      button('data-context-pick','引用素材库图片','image')+button('data-context-resources','从资料库选择','document') : category === 'skills' ?
      '<div class="popover-heading">运行制作技能</div>' +
      button('data-run-media="image" aria-haspopup="dialog"','商品图片技能','image') +
      button('data-run-media="video" aria-haspopup="dialog"','商品视频技能','video') +
      '<div class="popover-heading">引用到对话</div>' : '';
    body.innerHTML = prefix + extra + '<p role="status">正在读取…</p>';
    body.querySelector('button').focus();
    position();
    try {
      const rows = category === 'images' ? (await ctx.all('/v1/assets')).filter(a => ['image/png','image/jpeg'].includes(a.mediaType))
        .map(a => ({kind:'image', id:a.id, name:a.name})) : await sourceChoices(ctx, category, parent?.id);
      if (!ctx.active() || request !== generation) return;
      entries = rows;
      const empty = {skills:'暂无可引用的对话技能。',connections:'暂无已接入的连接器。',files:'暂无已授权的知识库。',context:'暂无可引用的项目或商品。'};
      body.querySelector('p').outerHTML = rows.length ? rows.map((entry,i) =>
        '<button type="button" aria-label="' + h(entry.name) + '" data-entry="' + i + '"><span>' + h(entry.name) +
        '</span>' + (entry.detail ? '<small>' + h(entry.detail) + '</small>' : '') + '</button>').join('') :
        '<p role="status">' + (empty[category] ?? '暂无可用条目。') + '</p>';
    } catch (error) {
      if (ctx.active() && request === generation) body.querySelector('p').textContent = describeError(error);
    }
    position();
  }
  panel.addEventListener('beforetoggle', event => { if (event.newState === 'open') home(); else generation++; });
  panel.addEventListener('toggle', () => {
    const open = panel.matches(':popover-open');
    trigger.dataset.open = String(open);
    trigger.innerHTML = studioIcon(open ? 'close' : 'plus');
  }, {signal: ctx.signal});
  panel.addEventListener('click', async event => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-back')) { if (back) void back(); else { home(); body.querySelector('button').focus(); } return; }
    if (target.dataset.pickMode) {
      const modeSelect = view.querySelector('.agent-mode');
      if (modeSelect) { modeSelect.value = target.dataset.pickMode; modeSelect.dispatchEvent(new Event('change', {bubbles:true})); }
      panel.hidePopover();
      view.querySelector('textarea').focus();
      return;
    }
    if (target.dataset.category) return browse(target.dataset.category, target.textContent);
    if (target.dataset.runMedia) {
      panel.hidePopover();
      return onMediaSkill(target.dataset.runMedia);
    }
    if (target.hasAttribute('data-context-resources')){
      panel.hidePopover();openResources(ctx,onAdd,()=>trigger.focus());return;
    }
    if (target.hasAttribute('data-context-pick')) return browse('images','素材库图片',{});
    if (target.hasAttribute('data-context-upload') || target.hasAttribute('data-context-text')) {
      panel.hidePopover();
      const image=target.hasAttribute('data-context-upload');
      if(!ctx.taskInputFolder || !window.showOpenFilePicker){(image?file:local).click();return;}
      const accept=image?{'image/png':['.png'],'image/jpeg':['.jpg','.jpeg']}:
        {'text/plain':['.txt','.md','.csv'],'application/pdf':['.pdf'],'application/octet-stream':['.docx','.xlsx']};
      window.showOpenFilePicker({startIn:ctx.taskInputFolder,multiple:false,types:[{description:image?'图片':'文档',accept}]})
        .then(async([handle])=>{const selected=await handle.getFile();if(ctx.active())await (image?onUpload:onText)(selected);})
        .catch(error=>{if(ctx.active() && error.name!=='AbortError')ctx.notify(describeError(error),'error');});
      return;
    }
    const entry = entries[Number(target.dataset.entry)];
    if (!entry) return;
    if (entry.kind === 'base') return browse('documents',entry.name,entry);
    panel.hidePopover();
    if (entry.kind === 'image') await onImage(entry); else onAdd(entry);
    view.querySelector('textarea').focus();
  });
  for (const [input,callback] of [[file,onUpload],[local,onText]]) input.addEventListener('change', () => {
    const selected = input.files[0];
    input.value = '';
    if (selected) void callback(selected);
  });
}


function openResources(ctx,add,restoreFocus){
  const dialog=document.createElement('dialog');
  dialog.className='ui-dialog agent-history-dialog';dialog.setAttribute('aria-label','引用资料库');
  dialog.innerHTML='<header class="ui-dialog-header"><h2>引用资料库</h2><button type="button" class="plain" data-close>关闭</button></header>'+
    '<div class="ui-dialog-body"><label>范围<select><option value="recent">最近访问</option><option value="mine">我的资料</option>'+
    '<option value="shared">与我共享</option><option value="favorites">收藏</option></select></label>'+
    '<label>搜索资料<input type="search" maxlength="160"></label><button type="button" class="plain" data-up hidden>上一级</button>'+
    '<div data-threads></div><p role="status"></p></div><footer class="ui-dialog-footer"><button class="primary" type="button" data-attach disabled>添加引用</button></footer>';
  document.body.append(dialog);dialog.showModal();
  const query=dialog.querySelector('input'),scope=dialog.querySelector('select'),up=dialog.querySelector('[data-up]');
  const list=dialog.querySelector('[data-threads]'),status=dialog.querySelector('p'),attach=dialog.querySelector('[data-attach]');
  const selected=new Map(),trail=[];let rows=[],epoch=0,timer;
  function count(){attach.disabled=!selected.size;attach.textContent=selected.size?'引用已选 '+selected.size+' 项':'添加引用';}
  async function load(){
    const generation=++epoch,params=new URLSearchParams({view:scope.value});
    if(query.value.trim())params.set('q',query.value.trim());else if(trail.length)params.set('parentId',trail.at(-1));
    up.hidden=!trail.length;rows=[];list.replaceChildren();status.textContent='正在读取资料…';
    try{
      const result=await ctx.all('/v1/resources?'+params);
      if(!dialog.open || generation!==epoch)return;
      rows=result;
      list.innerHTML=rows.map((row,index)=>row.kind==='folder'?'<button class="plain" type="button" data-folder="'+index+'">'+h(row.name)+' /</button>':
        '<label><input type="checkbox" data-pick="'+index+'"'+(selected.has(row.id)?' checked':'')+'> '+h(row.name)+'</label>').join('');
      status.textContent=result.length?'':'此范围内没有匹配的资料。';
    }catch(error){if(dialog.open && generation===epoch)status.textContent=describeError(error);}
  }
  query.oninput=()=>{epoch++;clearTimeout(timer);timer=setTimeout(load,180);};
  scope.onchange=()=>{trail.length=0;void load();};up.onclick=()=>{trail.pop();query.value='';void load();};
  list.onclick=e=>{const button=e.target.closest('[data-folder]');if(button){trail.push(rows[Number(button.dataset.folder)].id);scope.value='mine';query.value='';void load();}};
  list.onchange=e=>{const item=rows[Number(e.target.dataset.pick)];if(!item)return;
    if(e.target.checked)selected.set(item.id,{kind:'resource',id:item.id,name:item.name});else selected.delete(item.id);count();};
  const close=()=>{if(dialog.open)dialog.close();};
  attach.onclick=()=>{if(add([...selected.values()]))close();else status.textContent='未添加，请检查输入框已有的引用数量。';};
  dialog.querySelector('[data-close]').onclick=close;
  ctx.signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{clearTimeout(timer);ctx.signal.removeEventListener('abort',close);dialog.remove();if(ctx.active())restoreFocus();};
  void load();query.focus();
}
