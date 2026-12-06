importScripts('relay.js');
const popupUrl=chrome.runtime.getURL('popup.html');
const commands=new Set(['status','up','down','selection','disconnect']);
const session=chrome.storage.session;
function inspectDocument(){
  const marker=document.querySelector('[data-fai-browser-pair]');
  return {origin:location.origin,key:marker?.dataset.faiBrowserPair};
}
function commandPage(action,origin){
  if(location.origin!==origin)throw Error('网页地址已改变，请重新授权。');
  if(action==='up' || action==='down'){
    const previous=scrollY;
    window.scrollBy({top:Math.round(innerHeight*.85)*(action==='up'?-1:1),behavior:'instant'});
    return {moved:scrollY!==previous};
  }
  if(action==='selection'){
    const selected=getSelection();
    const editable=node=>(node?.nodeType===1?node:node?.parentElement)?.closest('input,textarea,[contenteditable]:not([contenteditable=false])');
    if(editable(document.activeElement)||editable(selected?.anchorNode)||editable(selected?.focusNode))return {text:''};
    return {text:(selected?.toString()??'').trim().slice(0,6000),origin};
  }
  throw Error('不支持的浏览器操作。');
}
async function run(msg,sender){
  if(sender.id!==chrome.runtime.id)throw Error('未授权的扩展请求。');
  let {studio,target,desktop}=await session.get(['studio','target','desktop']);
  if(desktop && Date.now()>desktop.expires){await session.remove(['desktop','target']);desktop=target=null;}
  if(target && Date.now()>target.expires){await session.remove('target');target=null;}
  if(msg.popup){
    if(sender.url!==popupUrl || !Number.isInteger(msg.tabId))throw Error('请从扩展面板操作。');
    if(msg.popup==='disconnect'){
      if(desktop)await exchange(desktop,'disconnect',{},3000).catch(()=>{});
      await session.clear();return {};
    }
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    if(tab?.id!==msg.tabId)throw Error('当前选项卡已改变。');
    const [frame]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:inspectDocument});
    const {origin,key}=frame.result;
    if(!/^https?:\/\//i.test(origin))throw Error('请选择普通网页。');
    const isStudio=studio?.tabId===tab.id;
    if(msg.popup==='inspect')return {studio:desktop?'本机 Windows 客户端':studio?.origin,target:target?.origin,canPair:Boolean(key),isStudio};
    if(msg.popup==='desktop'){
      const next=await pairDesktop(msg.code);
      if(desktop)await exchange(desktop,'disconnect',{},3000).catch(()=>{});
      await session.clear();await session.set({desktop:next});return {};
    }
    if(msg.popup==='pair'){
      if(!key)throw Error('请先开启智能体的浏览器操控，并停留在智能体设置页。');
      if(desktop)await exchange(desktop,'disconnect',{},3000).catch(()=>{});
      await session.clear();
      await session.set({studio:{tabId:tab.id,documentId:frame.documentId,origin,key}});
      await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[frame.documentId]},files:['bridge.js']});
      return {};
    }
    if(msg.popup!=='target' || (!studio && !desktop) || isStudio)throw Error('需要连接工作台并选择另一张网页。');
    await session.set({target:{tabId:tab.id,documentId:frame.documentId,origin,expires:Date.now()+3600000}});
    if(desktop)await chrome.scripting.executeScript({target:{tabId:tab.id,documentIds:[frame.documentId]},files:['target.js']});
    return {};
  }
  if(msg.tick){
    if(!desktop||sender.tab?.id!==target?.tabId||sender.documentId!==target?.documentId||sender.origin!==target?.origin)return {stop:true};
    await desktopPoll(desktop,target);return {};
  }
  if(!studio || sender.tab?.id!==studio.tabId || sender.documentId!==studio.documentId || sender.origin!==studio.origin ||
     msg.key!==studio.key || !commands.has(msg.action))throw Error('请在智能体设置页重新连接工作台。');
  if(msg.action==='disconnect'){await session.clear();return {};}
  if(msg.action==='status')return {target:target?.origin??''};
  if(!target)throw Error('请在目标网页的扩展面板授权操控。');
  const [result]=await chrome.scripting.executeScript({target:{tabId:target.tabId,documentIds:[target.documentId]},
    func:commandPage,args:[msg.action,target.origin]});
  if(!result?.result)throw Error('目标页面已关闭或刷新，请再次授权。');
  return result.result;
}
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  run(msg,sender).then(data=>reply({ok:true,...data}),error=>reply({ok:false,error:String(error.message).slice(0,200)}));
  return true;
});
async function revoke(id){
  const {studio,target}=await session.get(['studio','target']);
  if(studio?.tabId===id)await session.clear();
  else if(target?.tabId===id)await session.remove('target');
}
chrome.tabs.onRemoved.addListener(revoke);
chrome.tabs.onUpdated.addListener(async(id,change)=>{
  if(change.status!=='complete')return;
  const {studio,target}=await session.get(['studio','target']);
  const binding=[studio,target].find(entry=>entry?.tabId===id);
  if(!binding)return;
  try{
    await chrome.scripting.executeScript({target:{tabId:id,documentIds:[binding.documentId]},func:()=>true});
  }catch{
    const current=await session.get(['studio','target']);
    if(current.studio?.documentId===binding.documentId)await session.clear();
    else if(current.target?.documentId===binding.documentId)await session.remove('target');
  }
});
