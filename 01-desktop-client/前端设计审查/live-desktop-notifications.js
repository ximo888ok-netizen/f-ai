import { deviceValue,storeDeviceValue } from './studio-general-device.js';

export const desktopNoticeEnabled=()=>deviceValue('desktopNotifications')==='1' && window.Notification?.permission==='granted';

export async function setDesktopNotices(enabled) {
  if(enabled && (!window.Notification || await Notification.requestPermission()!=='granted'))
    throw Error('未取得系统通知权限，请在设备或浏览器的站点设置中允许通知。');
  storeDeviceValue('desktopNotifications',enabled?'1':'0');
  document.dispatchEvent(new Event('fai-notification-settings'));
}

// The initial read establishes a watermark. Opening the workbench must never replay historical messages.
export function desktopInboxWatcher(describe,setBadge) {
  let current,scope='',timer,last,busy=false;
  const stop=()=>{clearInterval(timer);timer=null;};
  async function read() {
    const ctx=current;
    if(!ctx || busy || !desktopNoticeEnabled()){if(!desktopNoticeEnabled())stop();return;}
    busy=true;
    try {
      const page=await ctx.api('/v1/notifications?limit=25');
      if(ctx!==current || !ctx.active() || !desktopNoticeEnabled())return;
      setBadge(page.unread);
      const latest=BigInt(page.items[0]?.id??0);
      if(last!==undefined && latest>last){
        const fresh=page.items.filter(i=>!i.readAt && BigInt(i.id)>last);
        if(fresh.length) {
          const first=fresh[0],info=describe(first),total=fresh.length;
          const note=new Notification(total===1?info.type:'工作区有 '+total+' 条新消息',{
            body:total===1?info.detail:'打开消息中心查看最新动态。',silent:deviceValue('notificationSound')==='0',
            tag:'fai-'+scope+'-'+first.id,
          });
          note.onclick=()=>{note.close();if(ctx.workspace.id===current?.workspace.id && ctx.account.id===current?.account.id){
            window.focus();document.querySelector('#sidebarInboxBtn')?.click();
          }};
        }
      }
      last=latest;
    }catch{ /* The next inbox poll retries using the current workspace session. */ }
    finally{busy=false;}
  }
  function start(){
    if(!current || !desktopNoticeEnabled()){stop();last=undefined;return;}
    if(!timer){void read();timer=setInterval(read,15000);}
  }
  document.addEventListener('fai-notification-settings',()=>{stop();last=undefined;start();});
  window.addEventListener('storage',event=>{if(event.key==='fai.general.device.desktopNotifications')start();});
  return ctx=>{
    const key=ctx?.account && ctx.workspace?[ctx.account.id,ctx.workspace.id].join('/'):'';
    if(scope!==key){scope=key;stop();last=undefined;}
    current=key?ctx:null;start();
  };
}
