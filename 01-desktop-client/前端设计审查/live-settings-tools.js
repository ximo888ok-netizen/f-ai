import { preferenceLabels } from './studio-nav-labels.js';
import { bindImmediatePreferences } from './live-settings-controls.js';
import { bindTextEditors } from './live-settings-memory.js';
import { action, field, h, input, item, link, panel, select } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { settingsScope } from './live-settings-directory.js';
import { connectedEntries } from './live-capability-center.js';
import { editableText, localNotesPanel } from './live-settings-memory.js';

export { checkbox } from './live-settings-controls.js';
import { actionPanel, checkbox, group, settingRow } from './live-settings-controls.js';

const styles=[['default','默认'],['professional','专业严谨'],['friendly','亲和友善'],['direct','直言不讳'],
  ['creative','天马行空'],['practical','高效务实'],['witty','毒舌吐槽'],['coaching','启发引导']];
export function conversationForm(p) {
  return group('基础设置',
    checkbox('chatWelcome','欢迎语',p.chatWelcome!==false,'进入新对话时显示欢迎内容。')+
    checkbox('chatShowChanges','显示文件修改过程',p.chatShowChanges===true,'在对话中展示工具产生的文件变更。')+
    settingRow('chatSendBehavior','队列发送方式',select('chatSendBehavior',[['queue','排队'],['interrupt','立即发送']],p.chatSendBehavior??'queue'),
      '排队会等待当前回复结束。立即发送会中断当前回复。')+
    settingRow('chatDetail','对话过程展示方式',select('chatDetail',[['compact','简洁'],['detailed','详细']],p.chatDetail??'compact'),'选择助理执行步骤的展示详略。'));
}

export function personalizationForm(ctx,p){
  const nickname=(name,title)=>settingRow(name,title,input(name,'maxlength="80" placeholder="点击输入称呼" value="'+h(p[name])+'"'));
  return group('称呼',nickname('userNickname','助理对你的称呼')+nickname('assistantNickname','助理的名字'))+
    group('回复风格',settingRow('replyStyle','默认语气',select('replyStyle',styles,p.replyStyle??'default')))+
    group('推荐',checkbox('chatStarters','首页任务推荐',p.chatStarters!==false,'在新对话中显示可选的任务示例。')+
      checkbox('chatFollowups','对话后续推荐',p.chatFollowups!==false,'显示与当前回复有关的下一步建议。'))+
    panel('给助理的指令',editableText('standingInstructions','长期指令',p.standingInstructions,1500,'添加每次对话都要遵守的要求'))+
    panel('人设设定',editableText('assistantPersona','人设设定',p.assistantPersona,1500,'设置助理的身份、性格和表达习惯'))+
    localNotesPanel(ctx);
}

const themes=[['glass','light','浅色'],['glass','dark','深色'],['glass','system','跟随系统'],['noir','dark','雾灰']];
export function appearance(ctx) {
  return '<div class="settings-preview"><div class="settings-preview-copy"><span>工作区预览</span><strong>'+h(ctx.workspace.name)+'</strong><span data-theme-caption></span></div></div>'+
    group('全部主题','<div class="settings-themes">'+themes.map(([palette,mode,label])=>
      '<button class="plain" type="button" data-select-palette="'+palette+'/'+mode+'"><i aria-hidden="true"></i>'+label+'</button>').join('')+'</div>')+
    group('界面风格','<div class="settings-style-line">'+(window.studioStyleOptions?.()??'')+action('玻璃材质与壁纸','open-material')+'</div>');
}
export function bindAppearance(ctx,p) {
  const buttons=settingsScope().querySelectorAll('[data-select-palette]');
  const selected=(palette,mode)=>{
    buttons.forEach(b=>{
      const active=b.dataset.selectPalette===palette+'/'+mode;
      b.setAttribute('aria-pressed',String(active));
      if(active)settingsScope().querySelector('[data-theme-caption]').textContent=b.textContent;
    });
  };
  const actual=()=>selected(document.documentElement.dataset.theme,
    document.querySelector('#themeDialog input[name=faiColorMode]:checked')?.value??p.theme??document.documentElement.dataset.scheme);
  actual();
  const observer=new MutationObserver(actual);
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-scheme']});
  ctx.signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  ctx.click('select-palette',value=>{
    const [studioTheme,theme]=value.split('/');
    window.applyStudioTheme(studioTheme,theme,true);
    document.dispatchEvent(new CustomEvent('studio-theme',{detail:{studioTheme,theme}}));
    selected(studioTheme,theme);
  });
  ctx.click('open-material',()=>document.querySelector('#themeDialog')?.showModal());
}

export function diagnosticPanel() {
  return actionPanel('服务诊断',action('检查服务和数据库','check'),'','<div id="checks" aria-live="polite"></div>');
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

export async function profile(ctx) {
  const name=ctx.account.displayName;
  const initial=Array.from(name?.trim()||'我')[0];
  const identity='<section class="settings-identity card live-panel"><div class="settings-avatar" aria-hidden="true">'+h(initial)+'</div><div class="settings-identity-info">'+
    '<div class="settings-profile-name" data-name-preview><strong>'+h(name)+'</strong>'+action('编辑昵称','edit-name')+'</div>'+
    '<form data-form="profile-name" class="settings-profile-name" hidden>'+field('昵称',input('displayName','required maxlength="100" value="'+h(name)+'"'))+
    '<button class="primary" type="submit">保存昵称</button>'+action('取消','cancel-name')+'</form>'+
    (ctx.account.email?'<p class="settings-email">'+h(ctx.account.email)+'</p>':'')+'</div>'+link('管理账户','account')+'</section>';
  const services=await connectedEntries(ctx);
  return identity+group('账号与工作区','<dl class="settings-account-facts"><div><dt>名称</dt><dd>'+h(ctx.workspace.name)+'</dd></div>'+
    '<div><dt>类型</dt><dd>'+h(ctx.workspace.kind==='enterprise'?'企业工作区':ctx.workspace.kind==='agent'?'代理工作区':'个人工作区')+'</dd></div></dl>')+
    group('工作区关联服务',services.map(service=>'<div class="settings-row"><div class="settings-row-copy"><strong>'+h(service.name)+'</strong><p>'+
      h(service.state)+'</p></div>'+link('查看连接','capabilities/connections/'+service.id)+'</div>').join(''))+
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

function preferenceForm(name,sections){
  return '<form class="live-form settings-preferences" data-form="'+name+'">'+sections+
    '<div class="settings-save"><button class="primary" type="submit">保存</button></div></form>';
}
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

export function bindPreferenceForms(ctx) {
  bindTextEditors(ctx);
  bindImmediatePreferences(ctx,['chatWelcome','chatShowChanges','chatSendBehavior','chatDetail',
    'userNickname','assistantNickname','replyStyle','chatStarters','chatFollowups']);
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
