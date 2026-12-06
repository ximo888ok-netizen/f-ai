import { action, confirmDialog, field, h, input, notice, path, select } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { railAction, railMenu } from './live-rail-menu.js';

const sessions=new WeakMap();
const sidebarSessions=new WeakMap();
function session(ctx,states=sessions) {
  if (!states.has(ctx)) states.set(ctx,{bulk:false,ids:new Set(),records:new Map(),views:new Set(),busy:false});
  return states.get(ctx);
}

export function recordDialog(ctx,title,fields,accept='保存') {
  return new Promise(resolve=>{
    const modal=document.createElement('dialog');
    modal.className='ui-dialog record-dialog';
    modal.setAttribute('aria-label',title);
    modal.innerHTML='<form method="dialog"><header class="ui-dialog-header"><h2>'+h(title)+'</h2></header>'+
      '<div class="ui-dialog-body live-form">'+fields+'</div><footer class="ui-dialog-footer">'+
      '<button value="cancel" formnovalidate>取消</button><button class="primary" value="confirm">'+h(accept)+'</button></footer></form>';
    const cleanup=()=>modal.close('cancel');
    modal.addEventListener('close',()=>{
      ctx.signal.removeEventListener('abort',cleanup);
      resolve(modal.returnValue==='confirm'?new FormData(modal.querySelector('form')):null);
      modal.remove();
    },{once:true});
    ctx.signal.addEventListener('abort',cleanup,{once:true});
    document.body.append(modal);
    modal.showModal();
    modal.querySelector('input,select,button')?.focus();
  });
}

export function sidebarTaskMenu(task,name,conversation=false) {
  const active=['queued','running'].includes(task.state);
  const btn=(label,op,icon,attrs='')=>railAction(label,icon,'data-record-action="'+op+'" '+attrs);
  const folder=conversation?task.projectId:Object.hasOwn(task,'groupProjectId')?task.groupProjectId:task.projectId;
  return railMenu(name+'的操作',
    btn(task.pinned?'取消置顶':'置顶','pin','pin')+btn('重命名','rename','copywriting')+
    btn(conversation?'打包成 MD 文件':'分享任务摘要','share','share')+
    '<hr>'+btn('分组','group','folderPlus')+btn('打开文件夹','folder','data',folder?'':'disabled title="请先将任务加入分组"')+
    btn('批量操作','batch','tasks')+'<hr>'+btn('归档','archive','archive',active?'disabled title="任务仍在运行"':'')+
    btn('删除任务','delete','trash',active?'disabled data-danger title="任务仍在运行"':'data-danger'));
}

export function taskRow(task,name,compact=false) {
  const btn=(label,op)=>action(label,'record-action',op);
  return '<article class="'+(compact?'record-line record-compact':'live-item record-line')+'" data-task-row="'+h(task.id)+'">'+
    '<input type="checkbox" data-record-check hidden aria-label="选择 '+h(name)+'">'+
    '<div class="record-info">'+(compact?'<a class="recent-item" href="#tasks/'+path(task.id)+'">'+h(name)+'</a>':
    '<strong>'+h(name)+'</strong><p class="live-muted"><span class="task-state-dot" data-state="'+h(task.state)+'">'+h(task.detail ?? '')+
    '</span></p><a class="smallbtn" href="#tasks/'+path(task.id)+'">查看任务</a>')+'</div>'+
    (compact?sidebarTaskMenu(task,name):'<details class="record-menu"><summary aria-label="'+h(name)+'的操作">⋯</summary><div>'+
    btn(task.pinned?'取消置顶':'置顶','pin')+btn('重命名','rename')+btn('分享任务摘要','share')+btn('分组','group')+
    (task.groupProjectId||(!('groupProjectId' in task)&&task.projectId)?btn('打开项目文件夹','folder'):'')+
    btn('批量操作','batch')+btn(task.archivedAt?'恢复':'归档',task.archivedAt?'restore':'archive')+btn('删除','delete')+
    '</div></details>')+'</article>';
}

export function bindTaskRows(ctx,root,items,projects,conversations) {
  const state=session(ctx,conversations?sidebarSessions:sessions);
  const register=items=>{for (const task of items) state.records.set(task.id,task);};
  register(items);
  const refresh=()=>{
    for (const box of root.querySelectorAll('[data-record-check]')) {
      box.hidden=!state.bulk;
      box.checked=state.ids.has(box.closest('[data-task-row]').dataset.taskRow);
    }
    const bar=root.querySelector('[data-record-toolbar]');
    if (bar) {
      const ids=[...state.ids];
      const archived=ids.length>0 && ids.every(id=>Boolean(state.records.get(id)?.archivedAt));
      const blocked=Boolean(conversations && ids.some(id=>isActive(state.records.get(id))));
      bar.hidden=!state.bulk;
      bar.innerHTML=state.bulk?'<div class="record-actions">'+action('全选当前列表','record-all')+
        '<span aria-live="polite">已选中 '+state.ids.size+' 项</span><button type="button" data-record-bulk="'+
        (archived?'restore':'archive')+'" '+(state.ids.size&&!blocked?'':'disabled')+'>'+(archived?'恢复':'归档')+'</button>'+
        '<button type="button" data-record-bulk="delete" '+(state.ids.size&&!blocked?'':'disabled')+'>删除</button>'+action('退出','record-exit')+'</div>':'';
    }
  };
  state.views.add(refresh);
  const refreshAll=()=>state.views.forEach(fn=>fn());
  const signal=ctx.signal;
  function isActive(record) {
    return ['queued','running'].includes(record?.state) || Boolean(conversations?.busy(record));
  }
  if(conversations) root.addEventListener('beforetoggle',event=>{
    if(event.newState!=='open'||!event.target.matches('.rail-menu'))return;
    const task=state.records.get(event.target.closest('[data-task-row]')?.dataset.taskRow);
    if(!task?.conversation)return;
    for(const op of ['archive','delete']){
      const btn=event.target.querySelector('[data-record-action="'+op+'"]');
      btn.disabled=isActive(task);
      btn.title=btn.disabled?'对话仍在处理':'';
    }
  },{capture:true,signal});
  const closeMenus=()=>root.querySelectorAll('.record-menu[open]').forEach(m=>m.open=false);
  root.addEventListener('contextmenu',event=>{
    const row=event.target.closest('[data-task-row]');
    if (!row || !row.querySelector('details.record-menu')) return;
    event.preventDefault();closeMenus();row.querySelector('details').open=true;
  },{signal});
  root.addEventListener('change',event=>{
    if (!event.target.matches('[data-record-check]')) return;
    const id=event.target.closest('[data-task-row]').dataset.taskRow;
    if (event.target.checked && state.ids.size===100 && !state.ids.has(id)) ctx.notify('每次最多选择 100 项。','error');
    else if (event.target.checked) state.ids.add(id); else state.ids.delete(id);
    refreshAll();
  },{signal});
  async function batch(action,ids) {
    if(!ids.length)return;
    if (conversations && ids.some(id=>isActive(state.records.get(id)))) throw Error('请等待正在处理的任务完成后再操作。');
    if (action==='delete' && !await confirmDialog('删除任务记录','从个人任务列表删除选中的 '+ids.length+' 项记录？','删除','取消',{focusCancel:true})) return;
    const threads=ids.filter(id=>state.records.get(id)?.conversation);
    if(threads.length){
      const tasks=ids.filter(id=>!state.records.get(id)?.conversation);
      let completed=0;
      try {
        if(tasks.length){
          await ctx.api('/v1/tasks/records/batch',{method:'POST',body:{action,ids:tasks}});
          tasks.forEach(id=>state.ids.delete(id));completed+=tasks.length;
        }
        for(const id of threads){
          await conversations.change(state.records.get(id),action);
          state.ids.delete(id);completed++;
        }
      } catch(error) {
        if(!completed)throw error;
        if(ctx.active())ctx.notify('已处理 '+completed+' 项，其余操作未完成。'+describeError(error),'error');
      }
      await conversations.refresh(action,tasks.length>0);
      return;
    }
    await ctx.api('/v1/tasks/records/batch',{method:'POST',body:{action,ids}});
    if(conversations){ids.forEach(id=>state.ids.delete(id));await conversations.refresh(action,true);}
    else ctx.reload();
  }
  async function handle(event) {
    const button=event.target.closest('button');
    if (!button||button.disabled||state.busy) return;
    if (button.hasAttribute('data-record-exit')) { state.bulk=false;state.ids.clear();refreshAll();return; }
    if (button.hasAttribute('data-record-enter')) {state.bulk=true;refreshAll();return;}
    if (button.hasAttribute('data-record-all')) {
      const ids=conversations?[...root.querySelectorAll('[data-task-row]')].filter(row=>!row.closest('[hidden]')).map(row=>row.dataset.taskRow):items.map(t=>t.id);
      if (ids.every(id=>state.ids.has(id))) ids.forEach(id=>state.ids.delete(id));
      else if (new Set([...state.ids,...ids]).size<=100) ids.forEach(id=>state.ids.add(id));
      else ctx.notify('每次最多选择 100 项。','error');
      refreshAll();return;
    }
    if (button.dataset.recordBulk) return batch(button.dataset.recordBulk,[...state.ids]);
    const task=state.records.get(button.closest('[data-task-row]')?.dataset.taskRow);
    if (!task || !button.dataset.recordAction) return;
    const op=button.dataset.recordAction, title=task.title||task.name||task.capabilityId;
    closeMenus();
    if (op==='batch') {
      state.bulk=true;
      if(state.ids.size<100)state.ids.add(task.id);
      else if(!state.ids.has(task.id))ctx.notify('每次最多选择 100 项。','error');
      refreshAll();return;
    }
    if (['archive','restore','delete'].includes(op)) return batch(op,[task.id]);
    if (op==='folder') {
      const {openProjectFolder}=await import('./live-project-folders.js');
      const project=Object.hasOwn(task,'groupProjectId')?task.groupProjectId:task.projectId;
      if(project)return openProjectFolder(ctx,project);
      return;
    }
    if (op==='share') {
      if(task.conversation){
        ctx.go('chat/thread/'+path(task.conversation)+'/export');
        return;
      }
      const text=title+'\n'+(task.detail||'')+'\n任务编号 '+(task.conversation ?? task.id);
      if (navigator.share) await navigator.share({title,text});
      else {await navigator.clipboard.writeText(text);ctx.notify('任务摘要已复制，可粘贴分享');}
      return;
    }
    let body;
    if (op==='pin') body={pinned:!task.pinned};
    if (op==='rename') {
      const data=await recordDialog(ctx,'重命名任务',field('任务名称',input('name','required maxlength="160" value="'+h(title)+'"')));
      if (!data) return;
      if (!data.get('name').trim()) throw new Error('请输入任务名称。');
      body={title:data.get('name').trim()};
    }
    if (op==='group') {
      const data=await recordDialog(ctx,'移动任务',field('目标分组',select('group',[['','未分组'],...projects.filter(p=>!p.archivedAt).map(p=>[p.id,p.name])],task.groupProjectId ?? '')));
      if (!data) return;
      body={groupProjectId:data.get('group')||null};
    }
    if(task.conversation){
      await conversations.change(task,op,body);
      await conversations.refresh(op,false);
      return;
    }
    await ctx.api('/v1/tasks/'+path(task.id)+'/record',{method:'PATCH',body});
    if(conversations)await conversations.refresh(op,true);
    else ctx.reload();
  }
  root.addEventListener('click',async event=>{
    if (state.busy) return;
    const op=handle(event);
    state.busy=true;
    try {await op;} catch(error){if(ctx.active() && error.name!=='AbortError')ctx.notify(describeError(error),'error');}
    finally{state.busy=false;}
  },{signal});
  refresh();
  return records=>{register(records);refresh();};
}

export const selectingTasks = ctx => session(ctx).bulk;
