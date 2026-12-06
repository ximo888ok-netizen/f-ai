import { action, field, form, h, input, item, link, panel, select, textarea } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { preferenceLabels } from './studio-nav-labels.js';
import { settingsScope } from './live-settings-directory.js';

function settingRow(name,title,control,description='',wide=false) {
  const id='setting-'+name;
  const attrs=' id="'+id+'"'+(description?' aria-describedby="'+id+'-help"':'');
  return '<div class="settings-row'+(wide?' settings-row-wide':'')+'"><div class="settings-row-copy"><label for="'+id+'">'+h(title)+'</label>'+
    (description?'<p id="'+id+'-help">'+h(description)+'</p>':'')+'</div>'+
    control.replace(' name=',attrs+' name=')+'</div>';
}
export const checkbox=(name,title,value,description='')=>settingRow(name,title,
  input(name,'type="checkbox" '+(value?'checked':'')),description);
function group(title,rows){
  return '<section class="settings-group card live-panel"><h2>'+h(title)+'</h2>'+rows+'</section>';
}
function preferenceForm(name,sections){
  return '<form class="live-form settings-preferences" data-form="'+name+'">'+sections+
    '<div class="settings-save"><button class="primary" type="submit">保存</button></div></form>';
}
const styles=[['default','默认'],['professional','专业严谨'],['friendly','亲和友善'],['direct','直言不讳'],
  ['creative','天马行空'],['practical','高效务实'],['witty','毒舌吐槽'],['coaching','启发引导']];
const sizeLabels=['小','较小','标准','较大','大','特大'];

export function preferencesForm(p){
  return preferenceForm('settings',group('通知',
    checkbox('taskNotifications',preferenceLabels.taskNotifications,p.taskNotifications!==false,'在消息中心接收任务完成、失败和取消的通知。')+
    checkbox('memberNotifications',preferenceLabels.memberNotifications,p.memberNotifications!==false)+
    checkbox('rightsNotifications','接收权利通知',p.rightsNotifications!==false))+
    group('对话记录',
      checkbox('rememberConversations','记住当前对话',p.rememberConversations!==false,'在这个标签页保留对话和输入草稿。')+
      checkbox('syncAgentConversations','同步至账号历史',p.syncAgentConversations===true,'同步后的新对话可在同一账号的工作区内查看。')+
      '<div class="settings-group-action">'+link('管理账号对话记录','settings/agent-history')+'</div>')+
    group('阅读',settingRow('chatFontSize','对话字号',select('chatFontSize',sizeLabels.map((name,i)=>[String(i+1),name]),String(p.chatFontSize??3)),'仅调整对话消息中的文字大小。')));
}

export function conversationForm(p) {
  return preferenceForm('conversation',group('会话与发送',
    checkbox('chatWelcome','显示欢迎语',p.chatWelcome!==false,'进入新对话时显示欢迎内容。')+
    settingRow('chatSendBehavior','运行时发送',select('chatSendBehavior',[['queue','排队'],['interrupt','立即发送']],p.chatSendBehavior??'queue'),
      '排队会等待当前回复结束。立即发送会中断当前回复。'))+
    group('过程显示',settingRow('chatDetail','过程展示',select('chatDetail',[['compact','简洁'],['detailed','详细']],p.chatDetail??'compact'),'选择助理执行步骤的展示详略。')+
      checkbox('chatShowChanges','显示文件修改过程',p.chatShowChanges===true,'在对话中展示工具产生的文件变更。')));
}

export function personalizationForm(p){
  return preferenceForm('personalization',group('称呼',
    settingRow('userNickname','助理如何称呼你',input('userNickname','maxlength="80" value="'+h(p.userNickname)+'"'))+
    settingRow('assistantNickname','助理的称呼',input('assistantNickname','maxlength="80" value="'+h(p.assistantNickname)+'"')))+
    group('回复偏好',settingRow('replyStyle','回复风格',select('replyStyle',styles,p.replyStyle??'default'))+
    settingRow('standingInstructions','长期指令',textarea('standingInstructions','maxlength="1500" rows="4"',p.standingInstructions??''),'在后续对话中持续使用的要求。',true))+
    group('推荐',checkbox('chatStarters','新建任务时推荐问题',p.chatStarters!==false)+
      checkbox('chatFollowups','对话结束后显示后续推荐',p.chatFollowups!==false)));
}

export function bindPreferenceForms(ctx) {
  for(const formNode of settingsScope().querySelectorAll('.settings-preferences[data-form]')){
    const mark=()=>{formNode.dataset.dirty='true';};
    formNode.addEventListener('input',mark);formNode.addEventListener('change',mark);
  }
  const save=async values=>{
    await ctx.api('/v1/settings',{method:'PATCH',body:values});
    if(values.rememberConversations===false) {
      const suffix=ctx.account.id+':'+ctx.workspace.id;
      const home='fai.agent.home.v1:'+suffix,prefix='fai.agent.conversation:'+suffix;
      try {for(const key of Object.keys(sessionStorage))if(key===home||key===home+':history'||key===prefix||key.startsWith(prefix+':'))sessionStorage.removeItem(key);}catch{}
    }
    if(ctx.active()){ctx.notify('偏好已保存。');ctx.reload();}
  };
  ctx.submit('settings',data=>{
    const values=Object.fromEntries([...Object.keys(preferenceLabels),'rightsNotifications'].map(k=>[k,data.has(k)]));
    if(!values.rememberConversations)values.syncAgentConversations=false;
    values.chatFontSize=Number(data.get('chatFontSize'));return save(values);
  });
  ctx.submit('personalization',d=>save({userNickname:d.get('userNickname').trim(),assistantNickname:d.get('assistantNickname').trim(),
    replyStyle:d.get('replyStyle'),standingInstructions:d.get('standingInstructions').trim(),chatStarters:d.has('chatStarters'),chatFollowups:d.has('chatFollowups')}));
  ctx.submit('conversation',d=>save({chatWelcome:d.has('chatWelcome'),chatShowChanges:d.has('chatShowChanges'),
    chatSendBehavior:d.get('chatSendBehavior'),chatDetail:d.get('chatDetail')}));
  ctx.submit('memory-preferences',d=>save({cloudMemory:d.has('cloudMemory'),rememberConversations:d.has('rememberConversations'),
    chatSkillShortcuts:d.has('chatSkillShortcuts'),...(!d.has('rememberConversations')?{syncAgentConversations:false}:{})}));
}

const themes=[['glass','light','白色玻璃'],['noir','dark','灰色玻璃'],['glass','dark','黑色玻璃'],['glass','system','跟随系统']];
export function appearance() {
  return panel('外观','<div class="settings-preview"><strong>寰球 AI</strong><span>工作区外观预览</span></div>'+
    '<div class="settings-themes">'+themes.map(([palette,mode,label])=>action(label,'select-palette',palette+'/'+mode)).join('')+'</div>'+
    (window.studioStyleOptions?.()??'')+action('玻璃材质与壁纸','open-material'));
}
export function bindAppearance(ctx,p) {
  const buttons=settingsScope().querySelectorAll('[data-select-palette]');
  const selected=(palette,mode)=>buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.selectPalette===palette+'/'+mode)));
  selected(p.studioTheme??document.documentElement.dataset.theme,p.theme??document.documentElement.dataset.scheme);
  ctx.click('select-palette',value=>{
    const [studioTheme,theme]=value.split('/');
    window.applyStudioTheme(studioTheme,theme,true);
    document.dispatchEvent(new CustomEvent('studio-theme',{detail:{studioTheme,theme}}));
    selected(studioTheme,theme);
  });
  ctx.click('open-material',()=>document.querySelector('#themeDialog')?.showModal());
}

export function diagnosticPanel() {
  return panel('服务诊断',action('检查服务和数据库','check')+'<div id="checks" aria-live="polite"></div>');
}
const stateText=s=>({ok:'正常',ready:'就绪',shared:'共享实例',dedicated:'独立实例',degraded:'需检查',unavailable:'不可用',preparing:'准备中'}[s]??s);
export function bindDiagnostic(ctx) {
  ctx.click('check',async()=>{
    const endpoints=[['运行状态','/health'],['数据库与迁移','/ready']];
    if(ctx.manager)endpoints.push(['资源诊断','/v1/diagnostics'],['工作区数据库','/v1/workspace/database']);
    const host=settingsScope().querySelector('#checks');host.textContent='正在检查…';
    const results=await Promise.allSettled(endpoints.map(([,url])=>ctx.api(url,url.startsWith('/v1/')?{}:{auth:false})));
    if(ctx.active())host.innerHTML=results.map((r,i)=>{
      if(r.status==='rejected')return item(endpoints[i][0],describeError(r.reason));
      const d=r.value;
      if(i===2)return item('资源诊断',[d.nodeVersion&&('Node.js '+d.nodeVersion),stateText(d.filesystem),d.memoryBytes&&((Number(d.memoryBytes)/1048576).toFixed(1)+' MiB'),
        d.uptimeSeconds!=null&&('已运行 '+d.uptimeSeconds+' 秒'),d.cpuMilliseconds!=null&&('CPU '+d.cpuMilliseconds+' 毫秒')].filter(Boolean).join(' · '));
      return item(endpoints[i][0],i===3?stateText(d.mode)+' · '+stateText(d.state):stateText(d.status));
    }).join('');
  });
}

export function profile(ctx) {
  const name=ctx.account.displayName;
  const initial=Array.from(name?.trim()||'我')[0];
  const identity='<section class="settings-identity card live-panel"><div class="settings-avatar" aria-hidden="true">'+h(initial)+'</div><div class="settings-identity-info">'+
    '<div class="settings-profile-name" data-name-preview><strong>'+h(name)+'</strong>'+action('编辑昵称','edit-name')+'</div>'+
    '<form data-form="profile-name" class="settings-profile-name" hidden>'+field('昵称',input('displayName','required maxlength="100" value="'+h(name)+'"'))+
    '<button class="primary" type="submit">保存昵称</button>'+action('取消','cancel-name')+'</form>'+
    (ctx.account.email?'<p class="settings-email">'+h(ctx.account.email)+'</p>':'')+'</div></section>';
  return identity+group('当前工作区','<dl class="settings-account-facts"><div><dt>名称</dt><dd>'+h(ctx.workspace.name)+'</dd></div>'+
    '<div><dt>类型</dt><dd>'+h(ctx.workspace.kind==='enterprise'?'企业工作区':ctx.workspace.kind==='agent'?'代理工作区':'个人工作区')+'</dd></div></dl>'+
    '<div class="settings-group-action live-row">'+link('工作区连接','capabilities/connections')+link('积分与额度','account')+'</div>')+
    '<div class="settings-account-exit">'+action('退出登录','profile-logout')+'</div>';
}
export function bindProfile(ctx){
  const scope=settingsScope();
  const node=scope.querySelector('[data-form=profile-name]');
  const preview=scope.querySelector('[data-name-preview]');
  const edit=start=>{
    node.hidden=!start;preview.hidden=start;node.elements.displayName.value=ctx.account.displayName;
    if(start){node.elements.displayName.focus();node.elements.displayName.select();}
    else preview.querySelector('button').focus();
  };
  ctx.click('edit-name',()=>edit(true));ctx.click('cancel-name',()=>edit(false));
  node.addEventListener('keydown',e=>{if(e.key==='Escape'&&!node.dataset.pending){e.preventDefault();edit(false);}});
  ctx.click('profile-logout',ctx.logout);
  ctx.submit('profile-name',async d=>{
    const value=d.get('displayName').trim();
    if(!value){node.elements.displayName.focus();ctx.notify('请输入昵称。','error');return;}
    const result=await ctx.api('/v1/auth/me',{method:'PATCH',tenant:false,body:{displayName:value}});
    if(ctx.active()){ctx.account.displayName=result.displayName;ctx.reload();}
  });
}
