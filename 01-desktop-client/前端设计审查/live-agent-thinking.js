import { mountOrb } from './vendor-thinking-orbs.js';

const looks={
  standby:{state:'idle',variant:'blink'},queued:{state:'waiting'},reasoning:{state:'reasoning'},
  searching:{state:'searching'},working:{state:'working'},retrying:{state:'retrying'},still:{state:'idle'},
};
const titles={queued:'等待模型开始',reasoning:'思考中',searching:'正在检索',working:'正在执行',retrying:'连接中断，正在续接'};
const search=new Set(['search_products','search_knowledge','search_assets']);
const media=new Set(['generate_image','suggest_media_directions','resize_image']);
const toolKinds={
  search_products:'search',search_knowledge:'search',search_assets:'search',
  list_tasks:'task',list_drafts:'file',get_balance:'task',
  create_listing_draft:'edit',remember:'edit',
  generate_image:'media',suggest_media_directions:'media',resize_image:'media',
};

function orb(svg,look,size) {
  let current, handle;
  function set(next) {
    if (next===current) return;
    handle?.destroy();
    current=next;
    handle=mountOrb(svg,{...looks[next],size,autoplay:next!=='still' && next!=='standby'});
  }
  set(look);
  return {set,destroy(){handle?.destroy();handle=current=null;}};
}

export function createThinking(container,{saved,signal,detail='compact'}={}) {
  const root=container.appendChild(document.createElement('section'));
  root.className='agent-thinking';
  root.innerHTML='<button type="button" class="agent-thinking-head" aria-expanded="false">'+
    '<svg class="agent-thinking-orb" aria-hidden="true"></svg><span></span><i aria-hidden="true"></i></button>'+
    '<div class="agent-thinking-body" hidden><ol></ol><p></p></div>';
  const head=root.firstElementChild,title=head.querySelector('span'),body=root.lastElementChild;
  const list=body.querySelector('ol'),summary=body.querySelector('p');
  const icon=orb(head.querySelector('svg'),'still',18);
  const steps=new Map();
  let reasoning=saved?.reasoning ?? '', elapsed=saved?.durationMs ?? 0, failed=saved?.failed ?? '';
  let since=null,timer,phase='queued',activeStep;
  const duration=()=>elapsed+(since===null?0:Date.now()-since);
  function render() {
    const seconds=Math.max(1,Math.round(duration()/1000))+' 秒';
    root.dataset.phase=since!==null?'running':failed?'failed':'done';
    title.textContent=since!==null?(activeStep?.label ?? titles[phase])+' · '+seconds:
      failed?'已中断 · '+seconds+' · '+failed:
      steps.size?'已完成 '+seconds+' · '+steps.size+' 个步骤':
      reasoning?'已思考 '+seconds:'已完成 '+seconds;
    root.hidden=Boolean(saved && since===null && !steps.size && !reasoning && !failed && !elapsed);
  }
  function activate(next) {
    if (since===null) {
      since=Date.now();failed='';
      clearInterval(timer);timer=setInterval(render,1000);
    }
    if(!['searching','working'].includes(next))activeStep=null;
    phase=next;icon.set(next);render();
  }
  function settle() {
    if (since!==null) {elapsed+=Date.now()-since;since=null;}
    clearInterval(timer);icon.set('still');render();
  }
  function step(value) {
    const current={...(steps.get(value.id) ?? {element:list.appendChild(document.createElement('li'))}),...value};
    steps.set(value.id,current);
    current.element.dataset.state=current.state;
    current.element.dataset.toolKind=current.kind ?? 'task';
    if(detail==='detailed' && current.detail){
      const details=document.createElement('details'),header=document.createElement('summary'),note=document.createElement('p');
      details.className='agent-step-detail';
      header.textContent=current.label;note.textContent=current.detail;details.append(header,note);current.element.replaceChildren(details);
    }else {
      const label=document.createElement('span');label.className='agent-step-label';label.textContent=current.label;
      current.element.replaceChildren(label);
      if(current.detail){
        const note=document.createElement('small');note.className='agent-step-note';note.textContent=current.detail;
        current.element.append(note);
      }
    }
  }
  head.addEventListener('click',()=>{
    const open=body.hidden;
    head.setAttribute('aria-expanded',String(open));
    body.hidden=!open;
  });
  if(detail==='detailed'){head.setAttribute('aria-expanded','true');body.hidden=false;}
  const api={
    phase:activate,
    appendReasoning(delta) {
      if (since===null || phase!=='reasoning') activate('reasoning');
      const more=delta.slice(0,Math.max(0,6000-reasoning.length));
      reasoning+=more;
      summary.append(more);
    },
    addStep({id,label,tool}) {
      const kind=toolKinds[tool] ?? (media.has(tool)?'media':'task');
      activeStep={id,label};step({id,label,kind,state:'running',detail:''});activate(search.has(tool)?'searching':'working');
    },
    completeStep(id,value){if(steps.has(id))step({id,...value});if(activeStep?.id===id)activeStep=null;render();},
    finish:settle,
    fail(message){failed=message;settle();},
    snapshot:()=>({reasoning,durationMs:duration(),...(failed?{failed}:{}),
      steps:[...steps.values()].map(({id,label,kind,state,detail})=>({id,label,kind,state,detail})),
    }),
    destroy(){clearInterval(timer);icon.destroy();signal?.removeEventListener('abort',api.destroy);},
  };
  if (saved) {
    summary.textContent=reasoning;
    for (const value of saved.steps ?? []) step(value);
    render();
  } else activate('queued');
  signal?.addEventListener('abort',api.destroy,{once:true});
  return api;
}

export function standby(signal) {
  let active, target;
  const hide=()=>{active?.destroy();active=null;target=null;};
  signal?.addEventListener('abort',hide,{once:true});
  return {hide,moveTo(svg,size=16){if(svg===target)return;hide();if(svg){target=svg;active=orb(svg,'standby',size);}}};
}
