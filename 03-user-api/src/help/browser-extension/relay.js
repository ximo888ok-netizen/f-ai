async function exchange(desktop,path,body,timeout=16000){
  const url='http://127.0.0.1:'+desktop.port+'/'+path;
  const response=await fetch(url,{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
    headers:{'content-type':'application/json',...(desktop.token?{authorization:'Bearer '+desktop.token}:{})},
    body:JSON.stringify(body),signal:AbortSignal.timeout(timeout)});
  if(!response.ok)throw Error('桌面端未接受连接，请核对配对码和有效期。');
  return response.json();
}
async function pairDesktop(code){
  const match=/^(\d{1,5})-([a-zA-Z0-9_-]{32})$/.exec(code??'');
  if(!match || +match[1]<1024 || +match[1]>65535)throw Error('请复制桌面端显示的完整配对码。');
  const port=Number(match[1]);
  const {token,expires}=await exchange({port},'pair',{code:match[2]},4000);
  if(typeof token!=='string'||!Number.isFinite(expires))throw Error('本机返回的配对结果无效。');
  return {port,token,expires};
}
let pendingPoll=false;
async function desktopPoll(desktop,target){
  if(pendingPoll)return;
  pendingPoll=true;
  try{
    const job=await exchange(desktop,'poll',{origin:target.origin});
    if(job.disconnected){await chrome.storage.session.remove(['desktop','target']);return;}
    if(!job.id || !['up','down','selection'].includes(job.action))return;
    const current=await chrome.storage.session.get(['target','desktop']);
    if(current.desktop?.token!==desktop.token || current.target?.documentId!==target.documentId || Date.now()>target.expires)return;
    let result;
    try{
      const [frame]=await chrome.scripting.executeScript({target:{tabId:target.tabId,documentIds:[target.documentId]},
        func:commandPage,args:[job.action,target.origin]});
      result=frame?.result??{error:true};
    }catch{result={error:true};}
    await exchange(desktop,'result',{id:job.id,...result},4000);
  }finally{pendingPoll=false;}
}
