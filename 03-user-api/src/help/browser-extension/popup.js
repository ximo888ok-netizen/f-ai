const status=document.querySelector('#status'),message=document.querySelector('#message');
const buttons=[...document.querySelectorAll('button')];
async function load(){
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  if(!tab || !/^https?:\/\//i.test(tab.url??'')){
    status.textContent='请在工作台或普通网页中打开扩展。';return;
  }
  const result=await chrome.runtime.sendMessage({popup:'inspect',tabId:tab.id});
  if(!result.ok)throw Error(result.error);
  status.textContent=(result.studio?'工作台 '+result.studio:'请先在工作台「智能体」设置中开启浏览器操控，然后点击连接。')+
    (result.target?' · 已授权 '+result.target:'');
  document.querySelector('#pair').disabled=!result.canPair;
  document.querySelector('#desktop').disabled=false;
  document.querySelector('#target').disabled=!result.studio || result.isStudio;
  document.querySelector('#disconnect').disabled=!result.studio;
  for(const button of buttons)button.onclick=async()=>{
    for(const control of buttons)control.disabled=true;
    try{
      if(button.id==='desktop' && !await chrome.permissions.request({origins:['http://127.0.0.1/*']}))throw Error('需要允许访问本机回环端口才能配对。');
      const reply=await chrome.runtime.sendMessage({popup:button.id,tabId:tab.id,code:button.id==='desktop'?document.querySelector('#code').value.trim():undefined});
      if(!reply.ok)throw Error(reply.error);
      document.querySelector('#code').value='';
      message.textContent=({pair:'已连接。请在目标网页再次打开扩展并授权。',desktop:'已配对本机。点击“授权操控当前网页”后返回桌面。',target:'已授权。回到工作台对话即可翻页或读取选区。',disconnect:'已断开连接。'})[button.id];
    }catch(error){message.textContent=error.message;}finally{await load().catch(error=>message.textContent=error.message);}
  };
}
load().catch(error=>message.textContent=error.message);
