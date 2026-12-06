import { action, confirmDialog, field, h, heading, input, link, notice, path } from './live-ui.js';

export async function ownedDirectory(ctx,skills) {
  const records=(await ctx.all('/v1/library')).filter(entry=>skills?entry.kind==='skill':entry.kind!=='skill' && !entry.builtin);
  if(!ctx.active())return;
  const title=skills?'已安装技能':'我的专家';
  const selected=new Set();
  let scope=skills?'all':'mine',kind='expert',bulk=false;
  ctx.html('<section class="owned-directory">'+heading(title)+
    '<div class="live-row">'+link('返回能力中心','capabilities/'+(skills?'skills':'experts'))+(skills?link('技能套件与来源','capabilities/markets'):'')+
    (ctx.manager?(skills?link('创建技能','skills/new')+action('导入技能包','import-skill')+action('批量管理','manage-skills'):
      link('创建专家','library/experts/new/expert')+link('组建专家团','library/experts/new/team')+link('用助理起草','chat/new/brief/expert')):'')+'</div>'+
    '<div class="resource-toolbar"><input type="search" aria-label="搜索'+title+'" placeholder="搜索名称或用途">'+
    (skills?'':action('专家','owned-kind','expert')+action('专家团','owned-kind','team'))+
    (skills?action('全部技能','owned-scope','all')+action('我导入或创建的','owned-scope','mine'):
      action('我创建的','owned-scope','mine')+action('工作区自建','owned-scope','all'))+'</div>'+
    '<div data-skill-batch hidden class="live-row"><label><input type="checkbox" data-all-skills> 选择当前结果</label>'+
    '<span role="status"></span>'+action('开启','batch-op','enable')+action('关闭','batch-op','disable')+action('卸载','batch-op','remove')+'</div>'+
    '<div class="live-grid" data-owned-list></div><dialog class="kb-dialog" aria-labelledby="import-title"><header><h2 id="import-title">导入技能包</h2>'+
    '<button class="smallbtn" data-dismiss type="button">关闭</button></header><form class="live-form" data-form="skill-import">'+
    field('SKILL.md 或 ZIP 套件（最多 256 KiB）',input('file','type="file" accept=".zip,.md" required'))+
    '<p class="live-muted">读取技能名称、描述与 Markdown 指令，保存为当前工作区的模型技能。</p>'+
    '<button class="smallbtn" type="submit">预览内容</button></form><div data-import-preview></div>'+
    '<button hidden class="primary" type="button" data-install-skills>确认导入</button></dialog></section>');
  const root=document.querySelector('.owned-directory'),search=root.querySelector('[type=search]'),list=root.querySelector('[data-owned-list]');
  const batch=root.querySelector('[data-skill-batch]'),all=batch.querySelector('input'),dialog=root.querySelector('dialog');
  let visible=[],payload;
  function counts(){
    all.checked=visible.length>0 && visible.every(e=>selected.has(e.id));
    all.indeterminate=!all.checked && visible.some(e=>selected.has(e.id));
    batch.querySelector('span').textContent='已选 '+selected.size+' 项';
    for(const btn of batch.querySelectorAll('button'))btn.disabled=!selected.size;
  }
  function show(){
    const q=search.value.trim().toLocaleLowerCase();
    visible=records.filter(e=>(skills || e.kind===kind) && (scope==='all' || e.createdBy===ctx.account.id) && (e.name+' '+e.description).toLocaleLowerCase().includes(q));
    list.innerHTML=visible.length?visible.map(e=>'<article class="card live-panel">'+(bulk?'<label><input type="checkbox" data-id="'+h(e.id)+'" aria-label="选择 '+h(e.name)+'" '+(selected.has(e.id)?'checked':'')+'> 选择</label>':'')+
      '<h2>'+h(e.name)+'</h2>'+notice(e.description)+notice((e.builtin?'内置':'工作区自建')+' · 版本 '+e.revision+' · '+(e.enabled?'已启用':'已停用'))+
      link('详情',(skills?'skills/':'library/experts/')+path(e.id))+'</article>').join(''):notice(search.value?'没有匹配的条目。':scope==='mine'?'尚未记录由你创建的条目。':'当前目录为空。');
    batch.hidden=!bulk;
    for(const b of root.querySelectorAll('[data-owned-scope]'))b.setAttribute('aria-pressed',String(b.dataset.ownedScope===scope));
    for(const b of root.querySelectorAll('[data-owned-kind]'))b.setAttribute('aria-pressed',String(b.dataset.ownedKind===kind));
    counts();
  }
  search.oninput=show;
  ctx.click('owned-scope',value=>{scope=value;selected.clear();show();});
  ctx.click('owned-kind',value=>{kind=value;show();});
  ctx.click('manage-skills',(_,b)=>{bulk=!bulk;selected.clear();b.textContent=bulk?'退出批量管理':'批量管理';show();});
  all.onchange=()=>{for(const e of visible){if(all.checked)selected.add(e.id);else selected.delete(e.id);}show();};
  list.onchange=event=>{const box=event.target.closest('[data-id]');if(box){if(box.checked)selected.add(box.dataset.id);else selected.delete(box.dataset.id);counts();}};
  ctx.click('batch-op',async op=>{
    const ids=[...selected];if(!ids.length)return;
    if(op==='remove' && !await confirmDialog('卸载选中技能','将从工作区移除 '+ids.length+' 项技能。','卸载','取消',{focusCancel:true}))return;
    await ctx.api('/v1/library/skills/batch',{method:'PUT',body:{ids,operation:op}});ctx.reload();
  });
  const preview=dialog.querySelector('[data-import-preview]'),install=dialog.querySelector('[data-install-skills]');
  const fileInput=dialog.querySelector('[type=file]');
  fileInput.onchange=()=>{payload=null;install.hidden=true;preview.replaceChildren();};
  ctx.click('import-skill',()=>dialog.showModal());
  ctx.click('dismiss',()=>dialog.close());
  ctx.submit('skill-import',async data=>{
    const file=fileInput.files[0];
    if(!file?.size || file.size>256*1024)throw new Error('请选择 256 KiB 以内的技能文件。');
    const encoded=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=()=>reject(new Error('读取文件失败。'));reader.readAsDataURL(file);});
    const proposed={format:file.name.toLowerCase().endsWith('.zip')?'zip':'markdown',dataBase64:encoded};
    const result=await ctx.api('/v1/library/import/preview',{method:'POST',body:proposed});
    if(!ctx.active() || file!==fileInput.files[0])return;
    preview.innerHTML=result.items.map(e=>'<p><strong>'+h(e.name)+'</strong> · '+h(e.description)+'</p>').join('');
    payload=proposed;install.hidden=false;
  });
  ctx.click('install-skills',async()=>{if(payload){await ctx.api('/v1/library/import',{method:'POST',body:payload});ctx.reload();}});
  show();
}
