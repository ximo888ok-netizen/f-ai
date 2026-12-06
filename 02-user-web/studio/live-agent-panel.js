import { h, uid } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { chatIcon } from './live-agent-search.js';
import { bindPanelBrowser } from './live-agent-panel-browser.js';
import { bindWidthDrag } from './live-sidebar-resize.js';

const labels={home:'新标签页',browser:'浏览器',files:'工作空间',changes:'变更',terminal:'CMD 终端'};
const icons={home:'desk',browser:'search',files:'data',changes:'document',terminal:'code'};
const launchers=[['browser','打开浏览器'],['files','查看文件夹'],['changes','查看变更'],['terminal','打开终端']];
const panelWidthKey='fai.studio.rightPanelWidth.v1';
const panelMinimum=280,splitReserve=264;

function bindPanelWidth(layout,panel,browser,signal){
  const grips=['左侧','右侧'].map((side,index)=>{
    const grip=document.createElement('div');
    grip.className='agent-panel-resizer';grip.tabIndex=0;
    grip.setAttribute('role','separator');
    grip.setAttribute('aria-label','调节右侧面板宽度（'+side+'）');
    grip.setAttribute('aria-orientation','vertical');
    grip.setAttribute('aria-controls',panel.id);
    index===0?panel.before(grip):panel.after(grip);
    return grip;
  });
  layout.style.setProperty('--agent-panel-min-width',panelMinimum+'px');
  layout.style.setProperty('--agent-panel-split-reserve',splitReserve+'px');
  const max=()=>Math.max(panelMinimum,layout.clientWidth-splitReserve);
  const width=()=>Math.round(panel.getBoundingClientRect().width);
  const sync=()=>{
    for(const grip of grips){
      grip.setAttribute('aria-valuemin',String(panelMinimum));
      grip.setAttribute('aria-valuemax',String(max()));
      grip.setAttribute('aria-valuenow',String(Math.min(max(),Math.max(panelMinimum,width()))));
    }
  };
  try {
    const saved=Number(localStorage.getItem(panelWidthKey));
    if(Number.isFinite(saved)&&saved>=panelMinimum)layout.style.setProperty('--agent-panel-width',Math.round(saved)+'px');
  } catch {}
  const observer=new ResizeObserver(sync);
  observer.observe(layout);observer.observe(panel);
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  for(const [index,grip] of grips.entries())bindWidthDrag(grip,{
    getWidth:width, direction:index===0?-1:1,signal,
    apply(value){
      layout.style.setProperty('--agent-panel-width',Math.min(max(),Math.max(panelMinimum,Math.round(value)))+'px');
      sync();
    },
    commit(){
      const preference=layout.style.getPropertyValue('--agent-panel-width');
      if(preference)try {localStorage.setItem(panelWidthKey,parseFloat(preference));} catch {}
    },
    setDragging(active){
      layout.toggleAttribute('data-agent-panel-resizing',active);
      browser.position();
    },
    reset(){
      layout.style.removeProperty('--agent-panel-width');
      try {localStorage.removeItem(panelWidthKey);} catch {}
      sync();
    },
  });
}

export function bindAgentPanel(ctx,layout,trigger,thread){
  const panel=document.createElement('aside');
  panel.className='agent-dock';panel.id='agent-right-panel';panel.hidden=true;panel.setAttribute('aria-label','右侧面板');
  panel.innerHTML='<div class="agent-dock-head"><div role="tablist" aria-label="面板标签页"></div>'+
    chatIcon('新标签页','plus','data-panel-add aria-keyshortcuts="Control+T Meta+T"')+
    chatIcon('展开面板','outward','data-panel-expand aria-pressed="false"')+
    chatIcon('关闭面板','desk','data-panel-hide')+'</div><div class="agent-dock-content" role="tabpanel" id="agent-dock-tabpanel"></div>';
  layout.append(panel);
  trigger.setAttribute('aria-controls',panel.id);trigger.setAttribute('aria-expanded','false');
  trigger.setAttribute('aria-keyshortcuts','Control+Shift+B Meta+Shift+B');
  const strip=panel.querySelector('[role=tablist]'),body=panel.querySelector('[role=tabpanel]');
  const expand=panel.querySelector('[data-panel-expand]');
  let tabs=[],selected='',projectScope='',abortContent;
  const current=()=>tabs.find(tab=>tab.id===selected);
  const browser=bindPanelBrowser(ctx,{
    active:tab=>!panel.hidden&&current()===tab,
    stateChanged(data){const tab=tabs.find(t=>t.id===data.id);if(tab){Object.assign(tab,data);labelsOnly();}},
    shortcut(key){if(key==='newTab')add();else if(key==='toggle')hide();},
  });
  bindPanelWidth(layout,panel,browser,ctx.signal);
  function label(tab){return tab.title||labels[tab.kind];}
  function labelsOnly(){
    const tab=current(),button=tab&&strip.querySelector('[data-panel-tab="'+tab.id+'"]');
    if(button){button.querySelector('span').textContent=label(tab);button.title=label(tab);}
  }
  function drawTabs(){
    strip.innerHTML=tabs.map(tab=>'<div class="agent-dock-tab-item"><button type="button" role="tab" id="panel-'+tab.id+
      '" aria-selected="'+(tab.id===selected)+'" aria-controls="agent-dock-tabpanel" tabindex="'+(tab.id===selected?0:-1)+
      '" data-panel-tab="'+tab.id+'" title="'+h(label(tab))+'">'+studioIcon(icons[tab.kind])+'<span>'+h(label(tab))+'</span></button>'+
      chatIcon('关闭标签页','close','data-panel-close="'+tab.id+'"')+'</div>').join('');
    strip.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function renderContent(){
    browser.unmount();abortContent?.abort();
    abortContent=new AbortController();
    body.replaceChildren();
    const tab=current();
    if(!tab||panel.hidden)return;
    body.setAttribute('aria-labelledby','panel-'+tab.id);
    if(tab.kind==='home'){
      body.innerHTML='<div class="agent-dock-launchers">'+launchers.map(([kind,name])=>
        '<button type="button" data-panel-kind="'+kind+'">'+studioIcon(icons[kind])+'<span>'+name+'</span>'+studioIcon('chevron')+'</button>').join('')+'</div>';
    }else if(tab.kind==='browser')browser.browserView(body,tab);
    else if(tab.kind==='terminal'){
      if(!tab.terminal){
        const pane=document.createElement('div'), controller=new AbortController();
        pane.className='agent-dock-terminal';
        tab.terminal={pane,controller};
        const {signal}=controller;
        void import('./live-agent-panel-terminal.js').then(({mountPanelTerminal})=>{
          if(!signal.aborted)mountPanelTerminal(pane,ctx,thread(),signal);
        }).catch(()=>{if(!signal.aborted)pane.textContent='CMD 终端暂时无法加载，请重试。';});
      }
      body.append(tab.terminal.pane);
    }
    else{
      const request=abortContent.signal;
      const pane=document.createElement('div');
      pane.className='agent-dock-project';body.append(pane);
      void import('./live-agent-panel-project.js').then(({mountPanelProject})=>{
        if(!request.aborted)return mountPanelProject(pane,ctx,tab.kind,thread(),request);
      }).catch(()=>{
        if(!request.aborted)pane.textContent='项目工具暂时无法打开，请重试。';
      });
    }
  }
  function select(id,focus=false){
    selected=id;drawTabs();renderContent();
    if(focus)strip.querySelector('[aria-selected=true]')?.focus();
  }
  function add(focus=true){
    if(tabs.length>=12){ctx.notify('右侧面板最多打开 12 个标签页。','error');return;}
    const tab={id:uid(),kind:'home'};tabs.push(tab);select(tab.id,focus);
  }
  function setExpanded(on){
    layout.toggleAttribute('data-agent-panel-expanded',on);
    expand.setAttribute('aria-pressed',String(on));
    expand.title=on?'恢复分栏':'展开面板';
    expand.setAttribute('aria-label',expand.title);browser.schedule();
  }
  function show(){
    panel.hidden=false;layout.setAttribute('data-agent-panel-open','');trigger.setAttribute('aria-expanded','true');
    if(!current())add();else select(selected,true);
  }
  function hide(restore=true){
    panel.hidden=true;layout.removeAttribute('data-agent-panel-open');trigger.setAttribute('aria-expanded','false');
    browser.unmount();abortContent?.abort();body.replaceChildren();setExpanded(false);
    if(restore)trigger.focus();
  }
  trigger.onclick=()=>panel.hidden?show():hide();
  panel.querySelector('[data-panel-hide]').onclick=()=>hide();
  panel.querySelector('[data-panel-add]').onclick=()=>add();
  expand.onclick=()=>setExpanded(!layout.hasAttribute('data-agent-panel-expanded'));
  panel.addEventListener('click',event=>{
    const clicked=event.target.closest('button');
    const data=clicked?.dataset;
    if(!data)return;
    if(data.panelTab && data.panelTab!==selected){select(data.panelTab,true);return;}
    if(data.panelKind){
      const tab=current();tab.kind=data.panelKind;drawTabs();renderContent();
      body.querySelector('input,button,a')?.focus();return;
    }
    if(data.panelClose){
      const idx=tabs.findIndex(tab=>tab.id===data.panelClose);
      if(idx===-1)return;
      const [tab]=tabs.splice(idx,1);
      if(tab.kind==='browser')browser.close(tab.id);
      tab.terminal?.controller.abort();
      if(!tabs.length)add();else if(selected===tab.id)select(tabs[Math.min(idx,tabs.length-1)].id,true);else drawTabs();
    }
  },{signal:ctx.signal});
  strip.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight'].includes(event.key)||!event.target.matches('[role=tab]'))return;
    event.preventDefault();
    const index=tabs.findIndex(t=>t.id===selected),step=event.key==='ArrowLeft'?-1:1;
    select(tabs[(index+step+tabs.length)%tabs.length].id,true);
  },{signal:ctx.signal});
  document.addEventListener('keydown',event=>{
    if(event.isComposing||event.altKey||!(event.ctrlKey||event.metaKey)||document.querySelector('dialog[open]'))return;
    const key=event.key.toLowerCase();
    if(event.shiftKey&&key==='b'){event.preventDefault();trigger.click();}
    if(!panel.hidden&&!event.shiftKey&&key==='t'){event.preventDefault();add();}
  },{signal:ctx.signal});
  ctx.signal.addEventListener('abort',()=>{
    hide(false);
    for(const tab of tabs){
      if(tab.kind==='browser')browser.close(tab.id);
      tab.terminal?.controller.abort();
    }
  },{once:true});
  return {
    sync(){
      const state=thread(),scope=state.id+':'+(state.projectId??'');
      if(scope!==projectScope){
        projectScope=scope;
        for(const tab of tabs){tab.terminal?.controller.abort();delete tab.terminal;}
        if(!panel.hidden&&['files','changes','terminal'].includes(current()?.kind))renderContent();
      }
    },
  };
}
