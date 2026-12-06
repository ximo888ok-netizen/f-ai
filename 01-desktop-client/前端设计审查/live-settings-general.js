import { action,h,input,link,select } from './live-ui.js';
import { bindImmediatePreferences,checkbox,group,settingRow } from './live-settings-controls.js';
import { settingsScope } from './live-settings-directory.js';
import { deviceCommand,deviceValue,native,storeDeviceValue } from './studio-general-device.js';
import { canPickTaskFolder,changeTaskFolder,taskFolder } from './live-project-folders.js';
import { desktopNoticeEnabled,setDesktopNotices } from './live-desktop-notifications.js';

const sizes=['小','较小','标准','较大','大','特大'];
const px=[13,14,15,16,18,20];
const bytes=n=>n<1048576?(n/1024).toFixed(1)+' KiB':(n/1048576).toFixed(1)+' MiB';
const status=(key,text)=>'<output data-general-status="'+key+'" role="status">'+h(text)+'</output>';
const deviceStatus=()=>'<span class="live-muted">仅 Windows 桌面端</span>';
const selects=(key,title,options,value,help)=>settingRow(key,title,select(key,options,value),help);
const memberPrefs=['locale','memberNotifications','rightsNotifications','taskNotifications','scheduledNotifications','diagnosticConsent','recommendLibrary','autoInstallSkills','autoUpdateSkills'];

function clearHistory(ctx) {
  const suffix=ctx.account.id+':'+ctx.workspace.id;
  const keys=['fai.agent.home.v1:'+suffix,'fai.agent.conversation:'+suffix,'fai.agent.assistant.v1:'+suffix];
  try{for(const key of Object.keys(sessionStorage))if(keys.some(k=>key===k||key.startsWith(k+':')))sessionStorage.removeItem(key);}catch{}
}

export function generalSettings(ctx,p) {
  const shell=Boolean(native()),canFolder=canPickTaskFolder();
  const win=(name,title,help)=>shell?checkbox(name,title,false,help):
    settingRow(name,title,deviceStatus(),help);
  const desktopAllowed=Boolean(window.Notification && window.isSecureContext);
  const size=p.chatFontSize??3;
  const html=group('常规',
    selects('locale','助理语言',[['zh-CN','简体中文'],['en-US','English']],p.locale??'zh-CN','用于模型回复和语音输入。')+
    settingRow('chatFontSize','对话字号',input('chatFontSize','type="range" min="1" max="6" step="1" value="'+size+'" aria-valuetext="'+sizes[size-1]+'"'),
      '调整对话消息的文字大小。').replace('</label>','</label>'+status('font',sizes[size-1]+' · '+px[size-1]+' px'))+
    selects('confirmLinks','外部链接',[['0','直接打开'],['1','打开前询问']],deviceValue('confirmLinks')??'0','打开工作台以外的网页时使用。')+
    selects('localOpen','本地文件',[['preview','优先在工作台预览'],...(native()?.postMessageWithAdditionalObjects?[['system','系统默认应用']]:[]),['download','下载副本']],deviceValue('localOpen')??'preview','项目文件夹中的文本和图片支持预览，其他文件可下载到本机。'))+
    group('权限',
      win('allowLocked','允许锁屏时启动本地任务','关闭后锁屏期间暂停领取新任务，已开始的任务继续运行。')+
      win('keepAwake','运行本地任务时防止系统休眠','任务执行期间保持系统唤醒，仍允许关闭显示器。')+
      win('autoStart','开机启动','登录当前 Windows 账号时启动工作台。')+
      settingRow('proxy','网络代理',shell?action('系统代理设置','system-proxy'):deviceStatus(),'桌面浏览器使用 Windows 代理设置。')+
      (ctx.manager?checkbox('autoInstallSkills','自动安装可信来源的技能',p.autoInstallSkills===true,'仅安装你亲自添加或刷新到工作区市场源的声明式技能。')+
        checkbox('autoUpdateSkills','自动更新技能与套件',p.autoUpdateSkills===true,'刷新来源时更新由该来源自动安装的技能，保留手动修改。'):'')+
      checkbox('recommendLibrary','推荐专家与技能',p.recommendLibrary!==false,'在能力中心显示专家主题和推荐技能。'))+
    group('存储',
      settingRow('cache','缓存位置与用量',shell?action('打开目录','open-cache'):status('usage','正在读取…'),
        shell?'本机 WebView2 磁盘缓存。':'此浏览器为当前站点分配的存储。').replace('</label>','</label>'+(shell?status('cachePath','正在读取…')+status('usage',''):''))+
      settingRow('defaultFolder','默认工作目录',canFolder||shell?'<div>'+action('更改目录','change-folder')+(shell?'<button class="plain" type="button" data-reset-folder hidden>恢复默认</button>':'')+'</div>':'<span class="live-muted">此浏览器不支持目录授权</span>',
        '新对话引用本地文件、新任务导出结果时从此目录开始选择。已有任务沿用原目录。').replace('</label>','</label>'+status('folder','使用浏览器默认目录'))) +
    group('通知',
      (desktopAllowed?checkbox('desktopNotifications','系统桌面通知',desktopNoticeEnabled(),'工作台打开期间，将新消息发送到系统通知中心。'):
        settingRow('desktopNotifications','系统桌面通知','<span class="live-muted">当前环境不支持</span>'))+
      (desktopAllowed?checkbox('notificationSound','通知提示音',deviceValue('notificationSound')!=='0','允许系统通知使用设备提示音。'):'')+
      checkbox('scheduledNotifications','定时任务结果',p.scheduledNotifications!==false,'在消息中心接收定时任务的执行结果。')+
      checkbox('taskNotifications','接收任务消息',p.taskNotifications!==false)+
      checkbox('memberNotifications','接收成员变更消息',p.memberNotifications!==false)+
      checkbox('rightsNotifications','接收权利通知',p.rightsNotifications!==false))+
    group('隐私',
      checkbox('diagnosticConsent','随反馈附上诊断数据',p.diagnosticConsent===true,'主动提交反馈时默认附上服务和数据库是否可用，可在提交前取消。')+
      checkbox('rememberConversations','记住当前对话',p.rememberConversations!==false,'在这个标签页保留对话和输入草稿。')+
      checkbox('syncAgentConversations','同步至账号历史',p.syncAgentConversations===true,'同步后的新对话可在同一账号的工作区内查看。')+
      '<div class="settings-group-action">'+link('管理账号对话记录','settings/agent-history')+'</div>');
  return {html,bind(){
    const scope=settingsScope();
    let localWorker=false;
    const folderScope=ctx.workspace.id+'/'+ctx.account.id;
    const folderButton=scope.querySelector('[data-change-folder]');
    function destination({folder,failures}){
      show('folder',(folder??'仅保存在工作台')+(failures?' · '+failures+' 项写入未完成，恢复目录访问后自动重试。':''));
      scope.querySelector('[data-reset-folder]').hidden=!folder;
    }
    const control=key=>scope.querySelector('[name="'+key+'"]');
    const show=(key,text)=>{const node=scope.querySelector('[data-general-status="'+key+'"]');if(node && ctx.active())node.textContent=text;};
    bindImmediatePreferences(ctx,memberPrefs);
    const remember=control('rememberConversations'),sync=control('syncAgentConversations');
    function bindValue(name,save) {
      const el=control(name);
      if(!el)return;
      const read=()=>el.type==='checkbox'?el.checked:el.value;
      let saved=read();
      ctx.on('[name="'+name+'"]','change',async()=>{
        const value=read();el.disabled=true;
        try{await save(value);saved=value;if(el.type==='checkbox')el.defaultChecked=value;if(ctx.active())ctx.notify('已保存。');}
        catch(error){if(el.type==='checkbox')el.checked=el.defaultChecked;else el.value=saved;
          if(name==='chatFontSize')describeFont();throw error;}
        finally{el.disabled=false;}
      });
    }
    const patch=body=>ctx.api('/v1/settings',{method:'PATCH',body});
    const font=control('chatFontSize');
    function describeFont(){const i=Number(font.value)-1;font.setAttribute('aria-valuetext',sizes[i]);show('font',sizes[i]+' · '+px[i]+' px');}
    font.addEventListener('input',describeFont);
    bindValue('chatFontSize',async value=>{
      await patch({chatFontSize:Number(value)});
      document.querySelector('.agent-home')?.style.setProperty('--agent-message-size',px[Number(value)-1]+'px');
    });
    sync.disabled=!remember.checked;
    if(sync.disabled)sync.checked=sync.defaultChecked=false;
    bindValue('rememberConversations',async value=>{
      sync.disabled=true;
      try{await patch({rememberConversations:value,...(!value?{syncAgentConversations:false}:{})});}
      catch(error){sync.disabled=!p.rememberConversations && p.rememberConversations!==undefined;throw error;}
      p.rememberConversations=value;sync.disabled=!value;
      if(!value){sync.checked=sync.defaultChecked=false;clearHistory(ctx);}
    });
    bindValue('syncAgentConversations',async value=>{
      remember.disabled=true;
      try{await patch({syncAgentConversations:value});}finally{remember.disabled=false;}
    });
    bindValue('localOpen',value=>storeDeviceValue('localOpen',value));
    bindValue('desktopNotifications',setDesktopNotices);
    bindValue('notificationSound',value=>storeDeviceValue('notificationSound',value?'1':'0'));
    if(shell) {
      folderButton.disabled=true;
      const names=['autoStart','allowLocked','keepAwake','confirmLinks'];
      names.forEach(k=>{control(k).disabled=true;});
      deviceCommand('read').then(({settings})=>{
        if(!ctx.active())return;
        localWorker=settings.localWorker;
        folderButton.disabled=!localWorker && !canFolder;
        if(localWorker){
          scope.querySelector('#setting-defaultFolder-help').textContent='将新建本机任务的结果自动写入所选文件夹，每个任务独立存放。';
          deviceCommand('taskFolder',folderScope).then(r=>{if(ctx.active())destination(r.destination);}).catch(e=>show('folder',e.message));
        }
        show('cachePath',settings.cachePath);
        for(const name of names){
          const el=control(name);
          if(name==='confirmLinks')el.value=settings[name]?'1':'0';else el.checked=el.defaultChecked=settings[name];
          if(!settings.localWorker && ['allowLocked','keepAwake'].includes(name)){
            scope.querySelector('#setting-'+name+'-help').textContent='当前部署由远程服务器执行任务。';continue;
          }
          el.disabled=false;
          bindValue(name,v=>deviceCommand(name,v===true||v==='1'?'1':'0'));
        }
        return deviceCommand('cacheSize').then(result=>show('usage',' · '+bytes(result.bytes)));
      }).catch(error=>{if(ctx.active())show('usage',error.message);});
      ctx.click('open-cache',()=>deviceCommand('openCache'));ctx.click('system-proxy',()=>deviceCommand('systemProxy'));
      ctx.click('reset-folder',async()=>{const r=await deviceCommand('resetTaskFolder',folderScope);if(ctx.active())destination(r.destination);});
    }else{
      bindValue('confirmLinks',value=>storeDeviceValue('confirmLinks',value));
      Promise.resolve(navigator.storage?.estimate()).then(info=>show('usage',typeof info?.usage==='number'?bytes(info.usage):'无法读取站点用量'))
        .catch(()=>show('usage','无法读取站点用量'));
    }
    if(canFolder||shell) {
      if(canFolder)taskFolder(ctx).then(f=>{if(f && !localWorker)show('folder',f.name);}).catch(e=>show('folder',e.message));
      ctx.click('change-folder',async()=>{try{if(localWorker){
        const r=await deviceCommand('pickTaskFolder',folderScope);if(ctx.active())destination(r.destination);return;
      }const f=await changeTaskFolder(ctx);if(f)show('folder',f.name);}
        catch(error){if(error.name!=='AbortError')throw error;}});
    }
    const focus=ctx.args[0]==='preferences' && Array.from(scope.querySelectorAll('[name]')).find(e=>e.name===ctx.args[1]);
    if(focus)focus.focus();
  }};
}
