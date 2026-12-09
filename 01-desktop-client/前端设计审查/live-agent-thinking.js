import { mountOrb } from './vendor-thinking-orbs.js';

const looks={
  standby:{state:'idle',variant:'blink'},queued:{state:'waiting'},reasoning:{state:'reasoning'},
  searching:{state:'searching'},working:{state:'working'},retrying:{state:'retrying'},
  answering:{state:'using'},still:{state:'idle'},
};
const titles={
  queued:'等待模型开始',reasoning:'思考中',searching:'正在检索',working:'正在执行',
  retrying:'连接中断，正在续接',answering:'正在回复',completed:'已完成',failed:'执行失败',stopped:'已停止',paused:'等待继续接收',
};
const terminal=new Set(['completed','failed','stopped','paused']);
const search=new Set(['search_products','search_knowledge','search_assets']);
const toolKinds={
  search_products:'search',search_knowledge:'search',search_assets:'search',
  list_tasks:'task',list_drafts:'file',get_balance:'task',
  create_listing_draft:'edit',remember:'edit',
  generate_image:'media',suggest_media_directions:'media',resize_image:'media',
};
const toolStates={running:'执行中',done:'完成',failed:'失败',waiting:'等待确认',stopped:'已停止'};
const reasoningLimit=6000;
const noteLimit=4000;
let nextDisclosure=0;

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
  root.innerHTML='<div class="agent-thinking-head"><svg class="agent-thinking-orb" aria-hidden="true"></svg>'+
    '<span class="agent-thinking-state" role="status"></span><span class="agent-thinking-time" aria-hidden="true"></span>'+
    '<button type="button" class="agent-thinking-toggle" aria-expanded="false" hidden>活动记录<i aria-hidden="true"></i></button></div>'+
    '<div class="agent-thinking-body" hidden><ol aria-label="活动时间线"></ol>'+
    '<small class="agent-step-note" hidden>部分活动细节已节选。</small></div>';
  const title=root.querySelector('.agent-thinking-state'),clock=root.querySelector('.agent-thinking-time');
  const button=root.querySelector('.agent-thinking-toggle'),body=root.lastElementChild,list=body.firstElementChild;
  body.id='agent-activity-'+(++nextDisclosure);
  button.setAttribute('aria-controls',body.id);

  const icon=orb(root.querySelector('svg'),'still',18);
  const activity=[],steps=new Map();
  let phase=Object.hasOwn(titles,saved?.phase)?saved.phase:saved?.failed?'failed':saved?'completed':'queued';
  let message=saved?.message ?? saved?.failed ?? '',elapsed=saved?.durationMs ?? 0,roundStart=0;
  let since=null,timer,activeStep,userOpen,confirmationPending,excerpted=Boolean(saved?.excerpted);
  const duration=()=>elapsed+(since===null?0:Math.max(0,Date.now()-since));
  const reasoningEntries=()=>activity.filter(row=>row.item.type==='reasoning');
  const reasoning=()=>reasoningEntries().map(row=>row.item.text).join('');

  function renderClock() {
    const text=Math.round(duration()/1000)+' 秒';
    if (clock.textContent!==text) clock.textContent=text;
  }

  function render() {
    const waiting=phase==='completed' && (confirmationPending ?? [...steps.values()].some(row=>row.item.state==='waiting'));
    root.dataset.phase=waiting?'waiting':phase;
    const label=waiting?'等待确认':activeStep?.item.label ?? titles[phase];
    const text=message?label+' · '+message:label;
    if (title.textContent!==text) title.textContent=text;
    root.hidden=Boolean(saved && !saved.phase && since===null && !activity.length && !message && !elapsed);
    const open=activity.length>0 && (userOpen ?? !terminal.has(phase));
    button.hidden=!activity.length;
    button.setAttribute('aria-expanded',String(open));
    body.hidden=!open;
    body.lastElementChild.hidden=!excerpted;
    renderClock();
  }

  function activate(next) {
    if (!Object.hasOwn(titles,next) || terminal.has(next)) return;
    if (since===null) {
      since=Date.now();
      timer=setInterval(renderClock,1000);
    }
    if (next!=='searching' && next!=='working') activeStep=null;
    phase=next;
    message='';
    icon.set(next);
    render();
  }

  function settle(next,value='') {
    if (since!==null) {
      elapsed=duration();
      since=null;
    }
    clearInterval(timer);
    phase=next;
    activeStep=null;
    message=value;
    icon.set('still');
    render();
  }

  function addText(type,text) {
    const node=list.appendChild(document.createElement('li'));
    node.dataset.activityType=type;
    const paragraph=node.appendChild(document.createElement('p'));
    paragraph.textContent=text;
    const row={item:{type,text},node,paragraph};
    activity.push(row);
    return row;
  }

  function step(value) {
    let row=steps.get(value.id);
    if (!row) {
      const node=list.appendChild(document.createElement('li'));
      node.dataset.activityType='tool';
      const content=node.appendChild(document.createElement('div'));
      content.className='agent-step';
      const label=content.appendChild(document.createElement('span'));
      label.className='agent-step-label';
      const state=content.appendChild(document.createElement('small'));
      state.className='agent-step-state';
      let result, text;
      if (detail==='detailed') {
        result=content.appendChild(document.createElement('details'));
        result.className='agent-step-detail';
        result.appendChild(document.createElement('summary')).textContent='查看结果';
        text=result.appendChild(document.createElement('p'));
      } else {
        text=result=content.appendChild(document.createElement('small'));
        text.className='agent-step-note';
      }
      row={item:{type:'tool',id:value.id,label:'',kind:'task',state:'running',detail:''},node,label,state,result,text};
      steps.set(value.id,row);
      activity.push(row);
    }
    const item=row.item;
    for (const key of ['label','kind','state','detail']) {
      if (typeof value[key]==='string') item[key]=value[key];
    }
    row.node.dataset.state=item.state;
    row.node.dataset.toolKind=item.kind;
    if (row.label.textContent!==item.label) row.label.textContent=item.label;
    const stateLabel=toolStates[item.state] ?? '';
    if (row.state.textContent!==stateLabel) row.state.textContent=stateLabel;
    row.result.hidden=!item.detail;
    if (row.text.textContent!==item.detail) row.text.textContent=item.detail;
    return row;
  }

  function reconcileReasoning(text) {
    if (typeof text!=='string') return;
    const round=activity.slice(roundStart).filter(row=>row.item.type==='reasoning');
    const previous=reasoningEntries().filter(row=>!round.includes(row)).map(row=>row.item.text).join('');
    let remaining=text.trim()?text.slice(0,Math.max(0,reasoningLimit-previous.length)):'';
    if (remaining.length<text.trim().length) excerpted=true;
    if (!round.length && remaining) addText('reasoning',remaining);
    for (const [index,row] of round.entries()) {
      const count=index===round.length-1?remaining.length:row.item.text.length;
      row.item.text=remaining.slice(0,count);
      remaining=remaining.slice(count);
      if (row.item.text) row.paragraph.textContent=row.item.text;
      else {
        row.node.remove();
        activity.splice(activity.indexOf(row),1);
      }
    }
    render();
  }

  button.addEventListener('click',()=>{userOpen=body.hidden;render();});
  const api={
    phase:activate,
    setConfirmationPending(value){confirmationPending=value;render();},
    nextRound(){roundStart=activity.length;activate('queued');},
    appendReasoning(delta) {
      if (since===null || phase!=='reasoning') activate('reasoning');
      const more=delta.slice(0,Math.max(0,reasoningLimit-reasoning().length));
      if(more.length<delta.length)excerpted=true;
      if(!more){render();return;}
      const last=activity.at(-1);
      if (activity.length>roundStart && last?.item.type==='reasoning') {
        last.item.text+=more;
        last.paragraph.append(more);
      } else if (more.trim()) addText('reasoning',more);
      render();
    },
    reconcileReasoning,
    note(text) {
      if (typeof text!=='string' || !text.trim()) return;
      const used=activity.reduce((count,row)=>count+(row.item.type==='note'?row.item.text.length:0),0);
      if(used+text.length>noteLimit)excerpted=true;
      if (used<noteLimit) addText('note',text.slice(0,noteLimit-used).toWellFormed());
      render();
    },
    addStep({id,label,tool}) {
      activeStep=step({id,label,kind:toolKinds[tool] ?? 'task',state:'running',detail:''});
      activate(search.has(tool)?'searching':'working');
    },
    completeStep(id,value) {
      if (steps.has(id)) step({id,...value});
      if (activeStep?.item.id===id) activeStep=null;
      render();
    },
    finish(){settle('completed');},
    fail(text){settle('failed',text);},
    pause(text,phase='stopped'){settle(phase,text);},
    // roundStart indexes the first activity of the current model round.
    // Text rows contain type and text. Tool rows retain the legacy step fields.
    snapshot:()=>({reasoning:reasoning(),durationMs:duration(),...(phase==='failed'&&message?{failed:message}:{}),
      steps:[...steps.values()].map(({item:{type,...fields}})=>fields),
      phase,...(message?{message}:{}),...(excerpted?{excerpted:true}:{}),roundStart,activity:activity.map(({item})=>({...item})),
    }),
    destroy(){clearInterval(timer);icon.destroy();signal?.removeEventListener('abort',api.destroy);},
  };
  if (saved) {
    if (Array.isArray(saved.activity)) {
      for (const value of saved.activity) {
        if (value?.type==='tool' && value.id) step(value);
        else if (['reasoning','note'].includes(value?.type) && typeof value.text==='string' && value.text.trim()) addText(value.type,value.text);
      }
    } else {
      for (const value of saved.steps ?? []) step(value);
      if (saved.reasoning?.trim()) addText('reasoning',saved.reasoning);
    }
    roundStart=Number.isInteger(saved.roundStart)?Math.max(0,Math.min(saved.roundStart,activity.length)):activity.length;
    render();
  } else activate('queued');
  if (signal?.aborted) api.destroy();
  else signal?.addEventListener('abort',api.destroy,{once:true});
  return api;
}

export function standby(signal) {
  let active, target;
  const hide=()=>{active?.destroy();active=null;target=null;};
  signal?.addEventListener('abort',hide,{once:true});
  return {hide,moveTo(svg,size=16){if(svg===target)return;hide();if(svg){target=svg;active=orb(svg,'standby',size);}}};
}

