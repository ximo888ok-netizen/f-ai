import { studioIcon } from './studio-icons.js';
import { h,confirmDialog } from './live-ui.js';
import { bindPopover } from './live-popover.js';
import { addReference,sourceChoices } from './live-agent-sources.js';
import { describeError } from './studio-errors.js';

const briefs={
  expert:'创建一位工作区专家。请帮我梳理专家名称、适用场景、所需资料、工作步骤和输出标准。',
  team:'创建一个工作区专家团。请帮我梳理目标、成员分工、协作顺序和最终交付物。',
};

export async function prepareAgentThread(ctx,store,newThread){
  const [intent,kind,id]=ctx.args;
  if((intent==='thread' || intent==='assistant') && kind)return store.load(kind);
  if(intent!=='new')return store.initial();
  const thread=newThread();
  if(kind==='knowledge'){
    const base=(await ctx.all('/v1/knowledge/bases')).find(item=>item.id===id);
    if(!base)throw new Error('当前工作区无法访问这个知识库。');
    Object.assign(thread,newThread(base));
  }else if(kind==='project'){
    const project=await ctx.api('/v1/projects/'+encodeURIComponent(id));
    if(project.archivedAt)throw new Error('项目已归档。请在活动项目中开始对话。');
    thread.projectId=project.id;
    thread.references=[{kind:'project',id:project.id,name:project.name}];
  }else if(kind==='resource'){
    const resource=await ctx.api('/v1/resources/'+encodeURIComponent(id));
    thread.references=[{kind:'resource',id:resource.id,name:resource.name}];
    thread.input=resource.kind==='link'?'围绕这个链接帮我整理资料：'+resource.url:'请帮我整理《'+resource.name+'》。';
  }else if(kind==='brief' && Object.hasOwn(briefs,id))thread.input=briefs[id];
  else if(kind==='expert' || kind==='team'){
    const match=(await sourceChoices(ctx,'experts')).find(entry=>entry.kind===kind && entry.id===id);
    if(!match)throw new Error('当前工作区无法使用此专家。');
    thread.references=[match];
  }
  if(ctx.active())window.history.replaceState(window.history.state,'','#chat');
  store.select(thread);
  if(thread.input || thread.references.length)store.saveInput(thread,thread.input);
  return thread;
}

function openCreateGroupDialog(ctx,{onCreated,restoreFocus}){
  const dialog=document.createElement('dialog');
  dialog.className='ui-dialog composer-group-dialog';dialog.setAttribute('aria-label','新建分组');
  dialog.innerHTML='<header class="ui-dialog-header"><h2>新建分组</h2>'+
    '<button class="composer-dlg-close" type="button" data-close aria-label="关闭">'+studioIcon('close')+'</button></header>'+
    '<form><div class="ui-dialog-body"><input type="text" maxlength="120" placeholder="输入分组名称" aria-label="分组名称">'+
    '<p class="composer-group-hint">分组可用于整理你的任务列表，还可 <a href="#resources" class="composer-inline-link">'+studioIcon('data')+'<span>关联工作区资料</span></a>，让寰球 AI 参考已有资料，并优先将生成的产物归档到关联项目内</p>'+
    '<p class="composer-group-status" role="status"></p></div>'+
    '<footer class="ui-dialog-footer"><button type="button" class="plain" data-cancel>取消</button>'+
    '<button type="submit" class="primary" data-save disabled>保存</button></footer></form>';
  document.body.append(dialog);dialog.showModal();
  const form=dialog.querySelector('form'),nameInput=dialog.querySelector('input'),save=dialog.querySelector('[data-save]'),status=dialog.querySelector('[role=status]');
  const close=()=>{if(dialog.open)dialog.close();};
  ctx.signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{ctx.signal.removeEventListener('abort',close);dialog.remove();if(ctx.active())restoreFocus?.();};
  dialog.querySelector('[data-close]').onclick=close;dialog.querySelector('[data-cancel]').onclick=close;
  dialog.querySelector('.composer-inline-link').onclick=close;
  nameInput.oninput=()=>{save.disabled=!nameInput.value.trim();status.textContent='';};
  form.onsubmit=async e=>{
    e.preventDefault();const name=nameInput.value.trim();if(!name || save.disabled)return;
    save.disabled=true;status.textContent='';
    try{const item=await ctx.api('/v1/projects',{method:'POST',body:{name}});await onCreated(item);close();}
    catch(error){status.textContent=describeError(error);save.disabled=!nameInput.value.trim();}
  };
  nameInput.focus();
}

function bindProjectChoice(ctx,view,{thread,store,busy,refresh}){
  const tray=view.querySelector('.composer-tray');
  const trigger=document.createElement('button');trigger.className='composer-tray-item agent-project-choice';trigger.type='button';
  trigger.setAttribute('popovertarget','composer-project-menu');trigger.setAttribute('aria-label','选择项目分组');
  trigger.innerHTML=studioIcon('data')+'<span data-project-label>项目分组</span>'+studioIcon('chevronDown');
  const panel=document.createElement('section');panel.id='composer-project-menu';panel.className='studio-popover composer-popover composer-project-popover';
  panel.setAttribute('popover','');panel.setAttribute('aria-label','选择项目分组');
  panel.innerHTML='<label class="composer-search-row">'+studioIcon('search')+'<input type="search" maxlength="120" placeholder="搜索分组" aria-label="搜索分组"></label>'+
    '<div class="composer-project-list" data-project-list></div><p class="composer-popover-status" role="status"></p><hr class="composer-menu-sep">'+
    (ctx.manager?'<button type="button" data-project-create>'+studioIcon('folderPlus')+'<span>新建分组</span></button>':'')+
    '<button type="button" data-project-folders>'+studioIcon('data')+'<span data-folder-action-label>管理项目文件夹</span></button>'+
    '<button type="button" data-project-clear>'+studioIcon('folderX')+'<span>不使用分组</span></button>';
  if(tray)tray.prepend(trigger,panel);else{view.querySelector('.agent-mode').after(trigger,panel);}
  const labelSpan=trigger.querySelector('[data-project-label]'),search=panel.querySelector('input');
  const list=panel.querySelector('[data-project-list]'),status=panel.querySelector('[role=status]'),folderBtn=panel.querySelector('[data-project-folders]');
  const position=bindPopover(trigger,panel,{signal:ctx.signal});
  let known=new Map(),saving=false;
  function draw(){
    const q=search.value.trim().toLocaleLowerCase(),activeId=thread().projectId;
    const rows=[...known.values()].filter(item=>item.name.toLocaleLowerCase().includes(q));
    list.innerHTML=rows.map(item=>'<button type="button" data-project="'+h(item.id)+'" aria-pressed="'+String(item.id===activeId)+'">'+
      studioIcon('data')+'<span>'+h(item.name)+'</span>'+studioIcon('check')+'</button>').join('');
    folderBtn.querySelector('[data-folder-action-label]').textContent=activeId?'管理项目文件夹':'浏览工作区资料';
    position();
  }
  async function choose(item){
    if(saving)return;saving=true;
    try{
      const target=thread(),refs=target.references.filter(ref=>ref.kind!=='project');
      await store.updateThread(target,{projectId:item?.id ?? null},item?addReference(refs,{kind:'project',id:item.id,name:item.name}):refs);
      store.saveInput(target,target.input ?? '');await refresh();
    }catch(error){status.textContent=describeError(error);}finally{saving=false;}
  }
  panel.addEventListener('beforetoggle',async e=>{
    if(e.newState!=='open')return;
    search.value='';status.textContent='正在读取分组…';list.replaceChildren();
    try{
      const projects=await ctx.all('/v1/projects');if(!panel.matches(':popover-open'))return;
      known=new Map(projects.map(item=>[item.id,item]));status.textContent=projects.length?'':'暂无项目分组';draw();search.focus();
    }catch(error){if(panel.matches(':popover-open'))status.textContent=describeError(error);}
  },{signal:ctx.signal});
  panel.addEventListener('toggle',()=>{trigger.dataset.open=String(panel.matches(':popover-open'));},{signal:ctx.signal});
  search.oninput=draw;
  list.onclick=async e=>{const btn=e.target.closest('[data-project]');if(btn){await choose(known.get(btn.dataset.project));if(panel.matches(':popover-open'))panel.hidePopover();}};
  panel.querySelector('[data-project-clear]').onclick=async()=>{await choose(null);if(panel.matches(':popover-open'))panel.hidePopover();};
  folderBtn.onclick=()=>{const id=thread().projectId;if(panel.matches(':popover-open'))panel.hidePopover();ctx.go(id?'projects/'+encodeURIComponent(id)+'/folders':'resources');};
  panel.querySelector('[data-project-create]')?.addEventListener('click',()=>{
    if(panel.matches(':popover-open'))panel.hidePopover();
    openCreateGroupDialog(ctx,{async onCreated(item){known.set(item.id,item);await choose(item);},restoreFocus:()=>trigger.focus()});
  });
  return ()=>{
    trigger.disabled=busy();
    const current=thread(),name=current.references.find(ref=>ref.kind==='project' && ref.id===current.projectId)?.name ?? known.get(current.projectId)?.name;
    labelSpan.textContent=name ?? (current.projectId?'已选项目':'项目分组');
    trigger.title=name ?? '选择项目分组';
  };
}

function styleAssistantActions(tools,history){
  for(const [item,icon,compact] of [[tools.querySelector('.agent-new'),studioIcon('plus'),true],
    [tools.querySelector('[data-find]'),studioIcon('search'),true],[tools.querySelector('a'),studioIcon('service'),false],
    [history,studioIcon('clock'),false]]){
    const label=item.textContent;
    item.setAttribute('aria-label',label);item.title=label;
    item.innerHTML=icon+'<span>'+h(label)+'</span>';
    item.classList.add('assistant-action');item.classList.toggle('assistant-action-icon',compact);
  }
}

export function bindAgentHistory(ctx,view,{store,thread,entries,select,refresh,reset,busy,remember,assistant}){
  if(!assistant){
    document.addEventListener('studio-rail-conversation',({detail})=>{
      const current=thread();
      if(current.id===detail.id)detail.current={thread:current,busy:busy()};
    },{signal:ctx.signal});
    document.addEventListener('studio-rail-conversations-updated',()=>{
      void refresh().catch(error=>{if(ctx.active())ctx.notify(describeError(error),'error');});
    },{signal:ctx.signal});
  }
  const syncProject=bindProjectChoice(ctx,view,{thread,store,busy,refresh});
  const tools=view.querySelector('.agent-thread-tools');
  const trigger=document.createElement('button');
  trigger.type='button';trigger.className='plain';trigger.textContent=assistant?'历史提问':'会话管理';
  tools.append(trigger);
  const connections=document.createElement('p');
  if(assistant){
    styleAssistantActions(tools,trigger);
    connections.className='agent-connections';connections.setAttribute('role','status');
    const channelStatus=(state,label,detail=label)=>{
      connections.dataset.state=state;connections.textContent=label;connections.title=detail;
    };
    channelStatus('loading','正在读取渠道…');
    view.querySelector('.assistant-heading-text').append(connections);
    sourceChoices(ctx,'connections').then(rows=>{
      if(!ctx.active())return;
      const names=rows.map(row=>row.name).join('、');
      if(rows.length)channelStatus('connected','已连接 · '+names);
      else channelStatus('empty','渠道未连接','当前工作区尚未接入消息或网盘连接器。');
    }).catch(error=>{if(ctx.active())channelStatus('error','渠道状态读取失败 · '+describeError(error));});
  }
  trigger.addEventListener('click',async()=>{
    if(busy())return;
    const dialog=document.createElement('dialog');
    dialog.className='ui-dialog agent-history-dialog';
    dialog.setAttribute('aria-label',trigger.textContent);
    dialog.innerHTML='<header class="ui-dialog-header"><h2>'+trigger.textContent+'</h2><button type="button" class="plain" data-close>关闭</button></header>'+
      '<div class="ui-dialog-body"><label>搜索对话<input type="search" maxlength="200" data-query></label>'+
      '<label>项目分组<select data-filter><option value="">全部项目</option></select></label><label><input type="checkbox" data-archived-only> 查看归档</label><div data-threads></div>'+
      (assistant?'<details><summary>本次对话的提问</summary><ul data-questions></ul></details>':'')+
      '<fieldset><legend>当前对话</legend><label>名称<input maxlength="200" data-title></label>'+
      '<label>所属项目<select data-group><option value="">无分组</option></select></label>'+
      '<label><input type="checkbox" data-pin> 置顶对话</label><label><input type="checkbox" data-archived> 归档对话</label><button type="button" class="smallbtn" data-save>保存</button><button type="button" class="plain" data-copy>复制会话文本</button><button type="button" class="plain" data-delete>删除当前对话</button></fieldset>'+
      (ctx.manager?'<details><summary>新建项目分组</summary><label>项目名称<input data-new-project maxlength="120"></label><button type="button" class="smallbtn" data-create>创建并选用</button></details>':'')+
      '<p role="status"></p></div>';
    const q=selector=>dialog.querySelector(selector),current=thread();
    document.body.append(dialog);dialog.showModal();q('[data-query]').focus();
    const close=()=>{if(dialog.open)dialog.close();};
    ctx.signal.addEventListener('abort',close,{once:true});
    dialog.addEventListener('close',()=>{ctx.signal.removeEventListener('abort',close);dialog.remove();if(ctx.active())trigger.focus();},{once:true});
    q('[data-close]').onclick=close;
    const filter=q('[data-filter]'),group=q('[data-group]'),output=q('[role=status]');
    if(current.persisted){
      const copyLink=document.createElement('button');copyLink.type='button';copyLink.className='plain';copyLink.textContent='复制账号内会话链接';
      q('fieldset').append(copyLink);
      copyLink.onclick=async()=>{
        const url=new URL(location.href);url.hash='chat/'+(assistant?'assistant/':'thread/')+encodeURIComponent(current.id);
        try{await navigator.clipboard.writeText(url.href);output.textContent='已复制链接，仅当前账号在此工作区可打开。';}
        catch(error){output.textContent=describeError(error);}
      };
    }
    q('[data-title]').value=current.title || entries().find(item=>item.id===current.id)?.title || '';
    q('[data-pin]').checked=Boolean(current.pinned);q('[data-archived]').checked=Boolean(current.archived);
    q('[data-archived-only]').checked=Boolean(current.archived);
    q('[data-copy]').onclick=async()=>{
      try {await navigator.clipboard.writeText(current.messages.map(m=>({user:'你',assistant:'助手',tool:'操作结果'}[m.role])+'：'+(m.content.text ?? '')).join('\n\n'));output.textContent='已复制会话文本。';}
      catch(error){output.textContent=describeError(error);}
    };
    q('[data-delete]').onclick=async event=>{
      if(!await confirmDialog('删除当前对话','删除后无法恢复这段对话。','删除','取消',{focusCancel:true}) || !dialog.open)return;
      const btn=event.target;btn.disabled=true;
      try {await store.remove(current);reset();await refresh();close();}
      catch(error){output.textContent=describeError(error);btn.disabled=false;}
    };
    const writable=remember && current.messages.length>0;
    q('fieldset').disabled=true;
    function list(){
      const query=q('[data-query]').value.trim().toLocaleLowerCase();
      const matches=entries().filter(item=>Boolean(item.archived)===q('[data-archived-only]').checked && (item.title ?? '').toLocaleLowerCase().includes(query) &&
        (!filter.value || filter.value===item.projectId)).sort((a,b)=>Number(Boolean(b.pinned))-Number(Boolean(a.pinned)));
      q('[data-threads]').innerHTML=matches.map(item=>'<button class="plain" type="button" data-thread="'+h(item.id)+'">'+
        (item.pinned?'置顶 · ':'')+h(item.title || '未命名对话')+'</button>').join('') || '<p>没有匹配的对话。</p>';
    }
    list();q('[data-query]').oninput=list;filter.onchange=list;q('[data-archived-only]').onchange=list;
    if(assistant)q('[data-questions]').innerHTML=current.messages.filter(m=>m.role==='user').map(m=>'<li>'+h(m.content.text)+'</li>').join('') || '<li>暂无提问。</li>';
    q('[data-threads]').onclick=event=>{const button=event.target.closest('[data-thread]');if(button){close();void select(button.dataset.thread);}};
    try {
      const projects=await ctx.all('/v1/projects');
      if(!dialog.open)return;
      for(const proj of projects){filter.add(new Option(proj.name,proj.id));group.add(new Option(proj.name,proj.id));}
      if(current.projectId && !projects.some(p=>p.id===current.projectId))group.add(new Option('原项目（当前不可选）',current.projectId));
      group.value=current.projectId || '';
      q('fieldset').disabled=!writable;
      q('[data-save]').onclick=async event=>{
        const title=q('[data-title]').value.trim();if(!title){output.textContent='请输入会话名称。';return;}
        const projectId=group.value || null;
        event.target.disabled=true;
        try{
          const project=projects.find(p=>p.id===projectId);
          const refs=current.references.filter(ref=>ref.kind!=='project');
          await store.updateThread(current,{title,pinned:q('[data-pin]').checked,archived:q('[data-archived]').checked,...(projectId!==current.projectId?{projectId}:{})},
            project?addReference(refs,{kind:'project',id:project.id,name:project.name}):refs);
          await refresh();close();
        }catch(error){output.textContent=describeError(error);event.target.disabled=false;}
      };
      const create=q('[data-create]');
      if(create)create.onclick=async()=>{
        const name=q('[data-new-project]').value.trim();if(!name){output.textContent='请输入项目名称。';return;}
        create.disabled=true;
        try{const project=await ctx.api('/v1/projects',{method:'POST',body:{name}});
          if(!dialog.open)return;
          close();ctx.go('chat/new/project/'+encodeURIComponent(project.id));
        }catch(error){output.textContent=describeError(error);create.disabled=false;}
      };
    }catch(error){output.textContent=describeError(error);}
  });
  return ()=>{syncProject();trigger.disabled=busy();trigger.hidden=!remember && !assistant;};
}
