import { chatIcon } from './live-agent-search.js';

const prefix='panel-browser:';
export function panelWebAddress(input){
  const text=input.trim();
  if(!text)return null;
  const looksLikeHost=/^(?:localhost|\[[\da-f:]+\]|[^\s/.]+\.[^\s/]+)(?::\d+)?(?:[/?#]|$)/i.test(text);
  let url;
  if(looksLikeHost)url=new URL('https://'+text);
  else if(/^[a-z][a-z\d+.-]*:/i.test(text))url=new URL(text);
  else {url=new URL('https://www.bing.com/search');url.searchParams.set('q',text);}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('请输入 HTTP 或 HTTPS 地址。');
  return url.href;
}

export function bindPanelBrowser(ctx,{active,stateChanged,shortcut}){
  const bridge=window.__faiPanelBrowser===true?window.chrome?.webview:null;
  let mount,lastBounds,scheduled=0;
  const signal=ctx.signal;
  const send=(action,values={})=>bridge?.postMessage(prefix+JSON.stringify({action,...values}));
  function onState(event){
    if(typeof event.data!=='string'||!event.data.startsWith(prefix))return;
    const data=JSON.parse(event.data.slice(prefix.length));
    if(data.shortcut){shortcut(data.shortcut);return;}
    stateChanged(data);
    if(mount?.tab.id===data.id)mount.update();
  }
  bridge?.addEventListener('message',onState);
  function layout(){
    const area=mount?.viewport;
    const box=area?.getBoundingClientRect();
    if(!bridge||signal.aborted||!area?.isConnected||!box?.width||!box.height||!active(mount.tab)||
      area.closest('[data-agent-panel-resizing]')||document.querySelector('dialog[open], [popover]:popover-open')){
      if(lastBounds){lastBounds=null;send('hide');}
      return;
    }
    const rect={id:mount.tab.id,x:box.x,y:box.y,width:box.width,height:box.height,
      scale:window.devicePixelRatio,viewportWidth:innerWidth,viewportHeight:innerHeight};
    const key=JSON.stringify(rect);
    if(key===lastBounds)return;
    lastBounds=key;send('setBounds',rect);
  }
  function schedule(){
    if(scheduled||!bridge)return;
    scheduled=requestAnimationFrame(()=>{scheduled=0;layout();});
  }
  const geometry=new ResizeObserver(schedule);
  const dialogs=new MutationObserver(schedule);
  if(bridge)dialogs.observe(document.body,{subtree:true,attributes:true,attributeFilter:['open']});
  window.addEventListener('resize',schedule,{signal});
  document.addEventListener('scroll',schedule,{capture:true,passive:true,signal});
  document.addEventListener('toggle',schedule,{capture:true,signal});
  signal.addEventListener('abort',()=>{
    cancelAnimationFrame(scheduled);geometry.disconnect();dialogs.disconnect();
    bridge?.removeEventListener('message',onState);send('hide');
  },{once:true});

  function unmount(){
    geometry.disconnect();mount=null;layout();
  }
  function browserView(container,tab){
    container.innerHTML='<form class="agent-browser-bar">'+
      chatIcon('后退','arrow','data-browser-back')+chatIcon('前进','arrow','data-browser-forward')+
      '<input type="text" aria-label="网址或搜索" placeholder="输入网址或搜索（Bing）" maxlength="2048" spellcheck="false">'+
      chatIcon('刷新','refresh','data-browser-reload')+'<a class="agent-dock-icon" aria-label="在系统浏览器打开" title="在系统浏览器打开" rel="noopener noreferrer" target="_blank" hidden>↗</a>'+
      '</form><div data-browser-viewport><p data-browser-status role="status">输入网址或搜索以打开网页。</p></div>';
    const form=container.querySelector('form'),field=form.querySelector('input'),viewport=container.querySelector('[data-browser-viewport]');
    const status=viewport.querySelector('p'),external=form.querySelector('a');
    const back=form.querySelector('[data-browser-back]'),forward=form.querySelector('[data-browser-forward]'),reload=form.querySelector('[data-browser-reload]');
    function update(){
      if(document.activeElement!==field)field.value=tab.url??'';
      external.hidden=!tab.url||(Boolean(bridge)&&!tab.url.startsWith('https:'));
      if(tab.url)external.href=tab.url;
      back.disabled=!tab.canGoBack;forward.disabled=!tab.canGoForward;reload.disabled=!tab.url;
      status.textContent=tab.error||(tab.loading?'正在加载网页…':tab.url?
        (bridge?'':'若页面无法嵌入，请在系统浏览器打开。'):'输入网址或搜索以打开网页。');
      schedule();
    }
    function browseWeb(address){
      if(address.startsWith('http:') && location.protocol==='https:'){
        status.textContent='这个 HTTP 页面可以在系统浏览器打开。';return;
      }
      viewport.querySelector('iframe')?.remove();
      const frame=document.createElement('iframe');
      frame.title='网页预览';frame.sandbox='allow-forms allow-scripts';frame.referrerPolicy='no-referrer';
      frame.src=address;viewport.append(frame);
    }
    form.onsubmit=event=>{
      event.preventDefault();
      try{
        const url=panelWebAddress(field.value);
        if(!url)return;
        tab.url=url;tab.title=new URL(url).hostname;tab.error='';tab.loading=Boolean(bridge);
        stateChanged(tab);
        update();
        if(bridge)send('navigate',{id:tab.id,url});else browseWeb(url);
      }catch(error){status.textContent=error.message;}
    };
    back.onclick=()=>send('back',{id:tab.id});
    forward.onclick=()=>send('forward',{id:tab.id});
    reload.onclick=()=>bridge?send('reload',{id:tab.id}):tab.url&&browseWeb(tab.url);
    mount={tab,viewport,update};
    if(!bridge&&tab.url)browseWeb(tab.url);
    geometry.observe(viewport);update();
  }
  return {browserView,unmount,close:id=>send('close',{id}),schedule,position:layout};
}
