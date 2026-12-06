import { action, confirmDialog, date, field, form, h, heading, input, link, list, notice, panel, path, select, uid } from './live-ui.js';

const apiRoot='/v1/skill-markets',pageRoot='capabilities/markets';
const kinds={zip:'ZIP 套件',folder:'本地文件夹'};
const to=id=>pageRoot+'/'+path(id);
const upper=256*1024;
function encoded(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(',')[1]);
    reader.onerror=()=>reject(new Error('文件读取失败，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

function editSource(ctx,source) {
  if (!ctx.manager)throw new Error('管理技能市场源需要工作区管理员权限。');
  const id=source?.id??uid(),back=source?to(id):pageRoot;
  const fields=field('来源名称',input('name','required maxlength="100" value="'+h(source?.name??'')+'"'))+
    field('来源类型',select('kind',Object.entries(kinds),source?.kind??'zip'))+
    '<label data-zip-picker>选择 ZIP 套件<input type="file" name="zip" accept=".zip,application/zip"></label>'+
    '<label data-folder-picker>选择包含 SKILL.md 的文件夹<input type="file" name="folder" webkitdirectory multiple></label>'+
    '<p class="live-muted" data-market-picked aria-live="polite"></p>'+
    notice('最多保存 16 个 SKILL.md，每个最多 16 KiB，套件最多 256 KiB。工作区保留技能名称、描述和 Markdown 指令。');
  ctx.html(heading(source?'刷新来源':'添加市场源')+panel('选择本地套件',form('skill-market',fields,source?'更新快照':'保存来源'))+link('取消',back));
  const node=document.querySelector('[data-form=skill-market]'),kind=node.elements.kind;
  const zip=node.elements.zip,folder=node.elements.folder;
  function selected() {
    if (kind.value==='zip') return [...zip.files];
    return [...folder.files].filter(f=>f.name.toLowerCase()==='skill.md' &&
      !(f.webkitRelativePath??'').split('/').includes('__MACOSX'));
  }
  const btn=node.querySelector('button.primary');
  function sync() {
    const useZip=kind.value==='zip',files=selected();
    node.querySelector('[data-zip-picker]').hidden=!useZip;
    node.querySelector('[data-folder-picker]').hidden=useZip;
    zip.disabled=!useZip;folder.disabled=useZip;
    const error=files.length>16?'最多选择 16 个技能。':files.some(f=>!f.size || f.size>(useZip?upper:16384))?'文件为空或超过大小限制。':
      files.reduce((total,f)=>total+f.size,0)>upper?'套件不能超过 256 KiB。':'';
    node.querySelector('[data-market-picked]').textContent=error || (files.length ? (useZip?files[0].name:'找到 '+files.length+' 个 SKILL.md') :
      !useZip && folder.files.length ? '文件夹中没有 SKILL.md。' : '');
    btn.disabled=Boolean(error)||files.length===0||!node.elements.name.value.trim();
  }
  function picked() {
    if (!node.elements.name.value.trim()) {
      const name=kind.value==='zip'?zip.files[0]?.name.replace(/\.zip$/i,''):folder.files[0]?.webkitRelativePath.split('/')[0];
      if(name)node.elements.name.value=name.slice(0,100);
    }
    sync();
  }
  kind.addEventListener('change',sync);node.elements.name.addEventListener('input',sync);
  zip.addEventListener('change',picked);folder.addEventListener('change',picked);sync();
  ctx.submit('skill-market',async()=>{
    const body={revision:source?.revision??0,name:node.elements.name.value.trim(),kind:kind.value};
    body.files=await Promise.all(selected().map(encoded));
    await ctx.api(apiRoot+'/'+path(id),{method:'PUT',body});
    ctx.go(to(id));
  });
}

async function sourcePage(ctx,source) {
  const items=await ctx.all('/v1/library');
  if (!ctx.active())return;
  const installed=new Set(items.filter(entry=>entry.kind==='skill').map(entry=>entry.name.toLowerCase()));
  const records=source.items.map((e,i)=>{
    const exists=installed.has(e.name.toLowerCase());
    const checkbox=ctx.manager?'<label><input type="checkbox" data-market-index="'+i+'" aria-label="选择 '+h(e.name)+'" '+(exists?'disabled':'')+'> 选择</label>':'';
    return '<article class="live-item">'+checkbox+'<div><strong>'+h(e.name)+'</strong>'+notice(e.description)+
      (exists?notice('工作区已有同名技能。'):'')+'<details><summary>查看技能指令</summary><pre class="live-result">'+h(e.instructions)+'</pre></details></div></article>';
  }).join('');
  ctx.html(heading(source.name,kinds[source.kind]+' · 版本 '+source.revision+' · '+date(source.updatedAt))+
    '<div class="live-row">'+link('返回市场源',pageRoot)+(ctx.manager?link('刷新来源',to(source.id)+'/refresh')+action('移除来源','drop-market'):'')+'</div>'+
    panel('来源技能',records+(ctx.manager?'<div class="live-row"><label><input type="checkbox" data-market-all> 全选可导入技能</label>'+
      '<span data-market-count role="status"></span><button class="primary" type="button" data-market-import disabled>导入所选技能</button></div>':'')));
  const all=document.querySelector('[data-market-all]');
  if (!all)return;
  const choices=[...document.querySelectorAll('[data-market-index]:not(:disabled)')];
  const selected=()=>choices.filter(b=>b.checked).map(b=>Number(b.dataset.marketIndex));
  function counts() {
    const n=selected().length;
    document.querySelector('[data-market-count]').textContent='已选 '+n+' 项';
    document.querySelector('[data-market-import]').disabled=!n;
    all.disabled=!choices.length;all.checked=n>0&&n===choices.length;all.indeterminate=n>0&&!all.checked;
  }
  for (const box of choices)box.addEventListener('change',counts);
  all.addEventListener('change',()=>{for(const box of choices)box.checked=all.checked;counts();});counts();
  ctx.click('market-import',async()=>{
    const payload=await ctx.api(apiRoot+'/'+path(source.id)+'/package',{method:'POST',body:{revision:source.revision,indices:selected()}});
    const result=await ctx.api('/v1/library/import',{method:'POST',body:payload});
    ctx.notify('已导入 '+result.items.length+' 项技能');ctx.reload();
  });
  ctx.click('drop-market',async()=>{
    if (!await confirmDialog('移除技能来源','移除「'+source.name+'」的来源快照？已经导入的技能仍可继续使用。','移除','取消',{focusCancel:true}))return;
    await ctx.api(apiRoot+'/'+path(source.id)+'?revision='+source.revision,{method:'DELETE'});ctx.go(pageRoot);
  });
}

export async function skillMarkets(ctx,id=ctx.args[1]) {
  if (id==='new')return editSource(ctx);
  if (id) {
    const source=await ctx.api(apiRoot+'/'+path(id));
    if(!ctx.active())return;
    return ctx.args[2]==='refresh'?editSource(ctx,source):sourcePage(ctx,source);
  }
  const sources=await ctx.all(apiRoot);
  ctx.html(heading('技能市场源')+'<div class="live-row">'+link('返回技能','capabilities/skills')+
    (ctx.manager?link('添加市场源',to('new')):'')+'</div>'+panel('工作区来源',list(sources,source=>
    '<article class="live-item"><strong>'+h(source.name)+'</strong>'+notice(kinds[source.kind]+' · '+source.count+' 项技能 · '+date(source.updatedAt))+
    link('浏览套件',to(source.id))+'</article>','还没有保存的技能来源。')));
}
