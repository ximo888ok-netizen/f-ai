import { studioIcon } from './studio-icons.js';
import { h,confirmDialog } from './live-ui.js';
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

function bindProjectChoice(ctx,view,{thread,store,busy,refresh}){
  const trigger=document.createElement('button');trigger.className='smallbtn agent-project-choice';trigger.type='button';
  trigger.setAttribute('aria-label','选择项目分组');view.querySelector('.agent-mode').after(trigger);
  let known=new Map();
  trigger.onclick=async()=>{
    if(busy())return;
    const dialog=document.createElement('dialog');dialog.className='ui-dialog agent-history-dialog';dialog.setAttribute('aria-label','选择项目分组');
    dialog.innerHTML='<header class="ui-dialog-header"><h2>项目分组</h2><button class="plain" type="button" data-close>关闭</button></header>'+
      '<div class="ui-dialog-body"><label>搜索项目<input type="search" maxlength="120"></label><div data-threads></div>'+
      (ctx.manager?'<button type="button" class="smallbtn" data-project-new>用输入的名称新建项目</button>':'')+'<p role="status">正在读取项目…</p></div>';
    const projectId=thread().projectId;
    if(projectId)dialog.querySelector('.ui-dialog-body').insertAdjacentHTML('beforeend','<a class="smallbtn" href="#projects/'+encodeURIComponent(projectId)+'/folders">管理项目文件夹</a>');
    document.body.append(dialog);dialog.showModal();
    const input=dialog.querySelector('input'),list=dialog.querySelector('[data-threads]'),status=dialog.querySelector('p');
    const target=thread();
    const close=()=>{if(dialog.open)dialog.close();};ctx.signal.addEventListener('abort',close,{once:true});
    dialog.onclose=()=>{ctx.signal.removeEventListener('abort',close);dialog.remove();if(ctx.active())trigger.focus();};
    dialog.querySelector('[data-close]').onclick=close;
    function draw(){
      list.innerHTML='<button class="plain" type="button" data-project="">无分组</button>'+[...known.values()]
        .filter(item=>item.name.toLocaleLowerCase().includes(input.value.trim().toLocaleLowerCase()))
        .map(item=>'<button type="button" class="plain" data-project="'+h(item.id)+'">'+h(item.name)+'</button>').join('');
    }
    async function choose(item){
      const refs=target.references.filter(ref=>ref.kind!=='project');
      await store.updateThread(target,{projectId:item?.id ?? null},item?addReference(refs,{kind:'project',id:item.id,name:item.name}):refs);
      store.saveInput(target,target.input ?? '');await refresh();close();
    }
    let saving=false;
    const run=async fn=>{if(saving)return;saving=true;try{await fn();}catch(error){status.textContent=describeError(error);}finally{saving=false;}};
    try{
      const projects=await ctx.all('/v1/projects');if(!dialog.open)return;
      known=new Map(projects.map(item=>[item.id,item]));status.textContent='';draw();input.oninput=draw;input.focus();
      list.onclick=e=>{const btn=e.target.closest('[data-project]');if(btn)void run(()=>choose(known.get(btn.dataset.project)));};
      const add=dialog.querySelector('[data-project-new]');
      if(add)add.onclick=()=>void run(async()=>{
        const name=input.value.trim();if(!name){status.textContent='请先输入项目名称。';return;}
        const item=await ctx.api('/v1/projects',{method:'POST',body:{name}});known.set(item.id,item);await choose(item);
      });
    }catch(error){status.textContent=describeError(error);}
  };
  return ()=>{
    trigger.disabled=busy();
    const current=thread(),name=current.references.find(ref=>ref.kind==='project' && ref.id===current.projectId)?.name ?? known.get(current.projectId)?.name;
    trigger.textContent=name ?? (current.projectId?'已选项目':'项目分组');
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
