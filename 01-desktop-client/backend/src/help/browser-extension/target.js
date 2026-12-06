if(!globalThis.faiDesktopPoll){
  globalThis.faiDesktopPoll=true;
  (async function poll(){
    let next=250;
    try{const answer=await chrome.runtime.sendMessage({tick:true});if(answer?.stop){globalThis.faiDesktopPoll=false;return;}if(!answer?.ok)next=2500;}
    catch{globalThis.faiDesktopPoll=false;return;}
    setTimeout(poll,next);
  })();
}
