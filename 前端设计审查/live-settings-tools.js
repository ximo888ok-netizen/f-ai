import { action, field, form, h, input, item, link, panel, select, textarea } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { preferenceLabels } from './studio-nav-labels.js';

export const checkbox=(name,label,value)=>field(label,input(name,'type="checkbox" '+(value?'checked':'')));
const styles=[['default','默认'],['professional','专业严谨'],['friendly','亲和友善'],['direct','直言不讳'],
  ['creative','天马行空'],['practical','高效务实'],['witty','毒舌吐槽'],['coaching','启发引导']];
const sizeLabels=['小','较小','标准','较大','大','特大'];

export function preferencesForm(p){
  return panel('工作区偏好',form('settings',Object.entries(preferenceLabels).map(([key,name])=>
    checkbox(key,name,p[key]??(key!=='syncAgentConversations'))).join('')+
    checkbox('rightsNotifications','接收权利通知',p.rightsNotifications!==false)+
    field('对话字号',select('chatFontSize',sizeLabels.map((name,i)=>[String(i+1),name]),String(p.chatFontSize??3))))+
    link('管理账号对话记录','settings/agent-history'));
}

export function conversationForm(p) {
  return panel('对话流',form('conversation',
    checkbox('chatWelcome','显示欢迎语',p.chatWelcome!==false)+checkbox('chatShowChanges','显示文件修改过程',p.chatShowChanges===true)+
    field('运行时发送',select('chatSendBehavior',[['queue','排队'],['interrupt','立即发送']],p.chatSendBehavior??'queue'))+
    field('过程展示',select('chatDetail',[['compact','简洁'],['detailed','详细']],p.chatDetail??'compact'))));
}

export function personalizationForm(p){
  return panel('称呼与回复',form('personalization',
    field('助理如何称呼你',input('userNickname','maxlength="80" value="'+h(p.userNickname)+'"'))+
    field('助理的称呼',input('assistantNickname','maxlength="80" value="'+h(p.assistantNickname)+'"'))+
    field('回复风格',select('replyStyle',styles,p.replyStyle??'default'))+
    checkbox('chatStarters','新建任务时推荐问题',p.chatStarters!==false)+
    checkbox('chatFollowups','对话结束后显示后续推荐',p.chatFollowups!==false)+
    field('长期指令',textarea('standingInstructions','maxlength="1500" rows="4"',p.standingInstructions??''))));
}

export function bindPreferenceForms(ctx) {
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
  const buttons=document.querySelectorAll('[data-select-palette]');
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
    const host=document.querySelector('#checks');host.textContent='正在检查…';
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
  return panel('个人主页','<div class="settings-profile-name" data-name-preview><strong>'+h(ctx.account.displayName)+'</strong>'+action('编辑昵称','edit-name')+'</div>'+
    '<form data-form="profile-name" class="settings-profile-name" hidden>'+field('昵称',input('displayName','required maxlength="100" value="'+h(ctx.account.displayName)+'"'))+
    '<button class="primary" type="submit">保存昵称</button>'+action('取消','cancel-name')+'</form>'+
    item(ctx.workspace.name,ctx.workspace.kind==='enterprise'?'企业工作区':'个人工作区')+
    (ctx.account.email?item('登录邮箱',ctx.account.email):'')+
    '<div class="live-row">'+link('工作区连接','capabilities/connections')+link('积分与额度','account')+action('退出登录','profile-logout')+'</div>');
}
export function bindProfile(ctx){
  const node=document.querySelector('[data-form=profile-name]');
  const preview=document.querySelector('[data-name-preview]');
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
