import { action, confirmDialog, date, field, form, h, input, link, notice, panel, textarea, uid } from './live-ui.js';
import { settingsScope } from './live-settings-directory.js';
import { bindImmediatePreferences, checkbox } from './live-settings-controls.js';
import { readLocalNotes, writeLocalNotes } from './studio-local-memory.js';

export function localNotesPanel(ctx) {
  let notes;
  try { notes=readLocalNotes(ctx); }
  catch { return panel('长期记忆',notice('当前设备未允许读取本地存储。')); }
  return panel('长期记忆',notice('笔记保存在本机。启用本地记忆后，将作为上下文提供给当前对话模型。')+
    editableText('local-notes','本机长期记忆',notes,1500,'写下希望跨会话记住的事项'));
}

export function editableText(name,label,value,limit,placeholder) {
  return '<form data-form="'+name+'" class="settings-text-editor">'+
    '<div data-text-preview><p data-empty="'+h(placeholder)+'" class="'+(value?'settings-note':'live-muted')+'">'+h(value||placeholder)+'</p>'+
    action('编辑','edit-text')+'</div><div data-text-edit hidden>'+
    field(label,textarea('content','maxlength="'+limit+'" rows="4"',value))+
    '<div class="live-row"><button class="primary" type="submit">保存</button>'+action('取消','cancel-text')+'</div></div></form>';
}

export function bindTextEditors(ctx) {
  for(const form of settingsScope().querySelectorAll('.settings-text-editor')){
    const edit=form.querySelector('[data-text-edit]'),preview=form.querySelector('[data-text-preview]');
    const open=on=>{
      edit.hidden=!on;preview.hidden=on;
      if(on)form.elements.content.focus();
      else {form.reset();preview.querySelector('button').focus();}
    };
    form.querySelector('[data-edit-text]').onclick=()=>open(true);
    form.querySelector('[data-cancel-text]').onclick=()=>open(false);
    ctx.submit(form.dataset.form,async data=>{
      const value=data.get('content').trim();
      if(form.dataset.form==='local-notes'){
        writeLocalNotes(ctx,value);
      }else{
        await ctx.api('/v1/settings',{method:'PATCH',body:{[form.dataset.form]:value}});
      }
      if(ctx.active()){
        const text=preview.querySelector('p');
        text.textContent=value||text.dataset.empty;
        text.className=value?'settings-note':'live-muted';
        form.elements.content.defaultValue=value;
        open(false);
        ctx.notify('已保存。');
      }
    });
  }
}

export async function memorySettings(ctx,p){
  const offset=/^\d{1,5}$/.test(ctx.args[1]??'')?Number(ctx.args[1])*20:0;
  const {items}=await ctx.api('/v1/memory?scope=personal&limit=21&offset='+offset);
  const page=items.slice(0,20);
  const editors=page.map(r=>'<details class="settings-memory-entry"><summary>'+h(r.content.slice(0,96))+'</summary>'+
    notice(date(r.createdAt))+form('memory-'+h(r.id),field('记忆内容',textarea('content','required maxlength="10000" rows="4"',r.content)),'保存更改')+'</details>').join('');
  const pagination='<div class="live-row">'+(offset?link('上一页','settings/memory/'+(offset/20-1)):'')+
    (items.length>20?link('下一页','settings/memory/'+(offset/20+1)):'')+'</div>';
  return {html:panel('记忆偏好',checkbox('cloudMemory','云端记忆',p.cloudMemory!==false,'在当前工作区保存和使用个人记忆。')+
    checkbox('localMemoryEnabled','本地记忆',p.localMemoryEnabled!==false,'对话时使用本机保存的长期笔记。')+
    checkbox('chatSkillShortcuts','本地技能入口',p.chatSkillShortcuts!==false,'在输入框中选择技能。'))+
    panel('管理云端记忆','<div class="settings-group-action">'+
      action('导入文本','import-memory')+(page.length?action('重置','reset-memory'):'')+
      input('memoryFile','type="file" accept=".md,.txt,text/plain,text/markdown" hidden')+'</div>'+
      '<details class="settings-memory-entry"><summary>添加记忆</summary>'+
      form('new-personal-memory',field('新记忆',textarea('content','required maxlength="10000" rows="4"')),'保存记忆')+'</details>'+
      (editors||notice('此工作区还没有个人云端记忆。'))+pagination+
      (ctx.enterprise?link('企业记忆','resources/memory/enterprise'):'')),bind(){
      const scope=settingsScope();
      bindImmediatePreferences(ctx,['cloudMemory','localMemoryEnabled','chatSkillShortcuts']);
      const add=async content=>{
        if(!content||content.length>10000)throw Error('记忆内容应为 1 至 10000 字。');
        await ctx.api('/v1/memory',{method:'POST',body:{scope:'personal',content}});
        if(ctx.active()){ctx.notify('记忆已保存。');ctx.go('settings/memory');}
      };
      ctx.submit('new-personal-memory',data=>add(data.get('content').trim()));
      for(const record of page)ctx.submit('memory-'+record.id,async data=>{
        const content=data.get('content').trim();
        if(content!==record.content)await ctx.api('/v1/memory/'+record.id+'/changes/'+uid(),{method:'PUT',body:{revision:record.revision,action:'update',content}});
        if(ctx.active()){ctx.notify('记忆已保存。');ctx.reload();}
      });
      const picker=scope.querySelector('[name=memoryFile]');
      ctx.click('import-memory',()=>picker.click());
      ctx.on('[name=memoryFile]','change',async()=>{
        const file=picker.files[0];picker.value='';
        if(!file)return;
        if(file.size>40000)throw Error('请选择 10000 字以内的 UTF-8 文本或 Markdown 文件。');
        const content=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()).trim();
        await add(content);
      });
      ctx.click('reset-memory',async()=>{
        if(!await confirmDialog('重置个人云端记忆','删除本工作区内你保存的全部个人云端记忆？此操作无法撤销。','删除记忆','取消',{focusCancel:true}))return;
        await ctx.api('/v1/memory/personal/all',{method:'DELETE'});
        if(ctx.active()){ctx.notify('个人云端记忆已清空。');ctx.go('settings/memory');}
      });
    }};
}
