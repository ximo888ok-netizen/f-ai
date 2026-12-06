import { action, field, form, h, input, item, link, list, notice, panel, select } from './live-ui.js';
import { bindImmediatePreferences, group, settingRow, checkbox, statusRow } from './live-settings-controls.js';
import { bindDiagnostic, diagnosticPanel } from './live-settings-tools.js';
import { settingsScope } from './live-settings-directory.js';
import { describeError } from './studio-errors.js';
import { fileRulePattern } from './agent-file-policy.js';
import { browserCommand, browserKey, nativeAppsAvailable } from './live-agent-companions.js';
import { resolveApiUrl } from './studio-session.js';

const choiceRow=(name,title,options,value,description)=>settingRow(name,title,select(name,options,value),description);
const nav=(title,tab)=>link(title,'settings/security/'+tab);
const danger=(message)=>'<p class="live-error" role="alert">'+h(message)+'</p>';

async function load(ctx,url){
  try{return {value:await ctx.api(url)};}catch(error){return {error:describeError(error)};}
}

async function save(ctx,values,query=''){
  const {preferences}=await ctx.api('/v1/settings'+query,{method:'PATCH',body:values});
  if(ctx.chatPreferences)Object.assign(ctx.chatPreferences,preferences);
  if(ctx.active())ctx.notify('设置已保存。');
}

function bindRows(ctx) {
  const root=settingsScope().querySelector('[data-runtime-preferences]');
  if(!root)return;
  bindImmediatePreferences(ctx,[...root.querySelectorAll('select[name],input[type=checkbox][name]')].map(node=>node.name));
  for(const node of root.querySelectorAll('input[type=number][name]')){
    let last=node.value;
    node.addEventListener('change',async()=>{
      if(!node.reportValidity())return;
      const raw=node.value;
      node.disabled=true;
      try{await save(ctx,{[node.name]:Number(raw)});last=raw;}
      catch(error){
        node.value=last;
        if(ctx.active())ctx.notify(describeError(error),'error');
      }finally{node.disabled=false;}
    },{signal:ctx.signal});
  }
}

export async function agentSettings(ctx,p){
  const harness=await load(ctx,'/v1/harness/plugins');
  const controls=group('团队管理',
    choiceRow('agentTeamMode','使用专家团',[['enabled','开启'],['disabled','禁用']],p.agentTeamMode??'disabled',
      '提出会审或协作请求时，按团队名称或唯一可用团队加入专家指引。手动指定的专家团始终可用。')+
    statusRow('工作区团队','管理可供对话使用的专家、关联技能和专家团。',link('管理团队','capabilities/experts')))+
    group('经济模式',checkbox('agentEconomy','压缩对话上下文',p.agentEconomy===true,
      '发送最近六条消息的节选，并缩短历史摘要和引用资料，以减少模型输入。'))+
    group('应用检索',checkbox('agentCrossSearch','跨应用检索',p.agentCrossSearch!==false,
      '允许智能体自行查询商品、任务、草稿、知识库和素材。你仍可从输入框主动引用资料。'))+
    group('电脑应用操控',
      (nativeAppsAvailable()?checkbox('agentDesktopControl','允许启动电脑应用',p.agentDesktopControl===true,
        '在对话中输入“打开计算器”或“打开记事本”，经 Windows 确认后启动。'):
        statusRow('启动电脑应用','新版 Windows 桌面客户端支持经确认打开记事本和计算器。','<span>需要桌面端</span>'))+
      (harness.error?danger('扩展运行时检查失败。'+harness.error):statusRow('本地扩展运行时',harness.value.available?
        '当前个人工作区可安装和管理 Harness 插件。':'此工作区未配置可安装插件的本地 Harness。',harness.value.available?link('管理扩展','capabilities/harness'):'')))+
    group('浏览器操控',checkbox('agentPageNavigation','打开工作台页面',p.agentPageNavigation!==false,
      '允许智能体跳转到已登记的工作台页面。')+
      checkbox('agentBrowserControl','操控已授权的浏览器标签页',p.agentBrowserControl===true,
        '连接当前设备并授权目标网页，可在对话中输入“浏览器向下翻页”“浏览器向上翻页”或“引用浏览器选区”。')+
      statusRow('当前页助手','仅连接用户选择的工作台和一个目标页面，目标授权一小时后失效。',
        '<a class="smallbtn" href="'+h(resolveApiUrl('/v1/help/browser-extension.zip'))+'" download="fai-browser-extension.zip">下载扩展</a>')+
      '<details><summary>手动安装与连接</summary>'+notice('在 Chrome 或 Edge 扩展管理页启用开发者模式，解压下载包，选择“加载已解压的扩展”。'+(nativeAppsAvailable()?
        '开启操控并生成本机配对码，在目标网页打开扩展，展开“与 Windows 桌面端配对”并输入配对码。配对成功后点击“授权操控当前网页”。':
        '在浏览器中登录工作台并打开本页，启用操控后点击扩展的“连接当前工作台”。再到目标网页点击“授权操控当前网页”。')+'刷新目标网页后需重新授权。')+'</details>'+
      (nativeAppsAvailable()?'<div class="settings-group-action">'+action('生成本机配对码','pair-desktop-browser')+'<output data-pair-code role="status"></output></div>':'')+
      '<div class="settings-group-action"><output data-browser-status role="status"></output>'+action('检查连接','probe-browser')+
      '<button hidden class="plain" type="button" data-disconnect-browser>断开</button></div>');
  return {html:'<div class="settings-preferences" data-runtime-preferences>'+controls+'</div>',bind(){
    bindRows(ctx);
    const root=settingsScope(),toggle=root.querySelector('[name=agentBrowserControl]'),output=root.querySelector('[data-browser-status]');
    const disconnect=root.querySelector('[data-disconnect-browser]');
    async function probe(){
      if(!ctx.active())return;
      if(!toggle.checked){
        delete output.dataset.faiBrowserPair;disconnect.hidden=true;output.textContent='浏览器操控已关闭。';return;
      }
      output.dataset.faiBrowserPair=browserKey(ctx);
      try{
        const state=await browserCommand(ctx,'status');if(!ctx.active())return;
        output.textContent=state.target?'已连接 '+state.target:state.connected===false?'等待本机浏览器配对。':'工作台已连接，等待目标网页授权。';disconnect.hidden=state.connected===false;
      }catch{if(ctx.active()){output.textContent='等待浏览器扩展连接。';disconnect.hidden=true;}}
    }
    document.addEventListener('studio-preferences-saved',async({detail})=>{
      if(detail.accountId!==ctx.account.id || detail.workspaceId!==ctx.workspace.id || !Object.hasOwn(detail.patch,'agentBrowserControl'))return;
      if(!detail.patch.agentBrowserControl)await browserCommand(ctx,'disconnect').catch(()=>{});
      void probe();
    },{signal:ctx.signal});
    ctx.click('probe-browser',probe);
    ctx.click('pair-desktop-browser',async()=>{
      if(!toggle.checked)throw Error('请先开启浏览器操控。');
      const {code}=await browserCommand(ctx,'pair');
      if(ctx.active())root.querySelector('[data-pair-code]').textContent=code+'（两分钟内有效）';
    });
    ctx.click('disconnect-browser',async()=>{await browserCommand(ctx,'disconnect');await probe();});
    window.addEventListener('fai-browser-ready',probe,{signal:ctx.signal});void probe();
  }};
}

async function fileRules(ctx,p){
  const rules=[...(p.agentFileRules??[])];
  const dirs=ctx.manager?await load(ctx,'/v1/diagnostics'):null;
  const directories=dirs?.error?danger(dirs.error):dirs?.value?
    list(dirs.value.directories??[],d=>item(d.id,'读取 '+d.read+' · 写入 '+d.write),'服务未返回目录。'):notice('服务目录检查由工作区管理员执行。');
  const lines=rules.map((r,i)=>'<tr><td>'+h(r.pattern)+'</td><td>'+h(r.access==='allow'?'允许':'拒绝')+'</td><td>'+
    (i?action('上移','move-rule',String(i)):'')+action('删除','remove-rule',String(i))+'</td></tr>').join('');
  let busy=false;
  async function change(next){
    if(busy)return;
    busy=true;
    try{await save(ctx,{agentFileRules:next},'?fileRulesRevision='+(p.agentFileRulesRevision??0));if(ctx.active())ctx.reload();}
    finally{busy=false;}
  }
  return {html:nav('返回安全中心','overview')+panel('文件安全',
    notice('按顺序检查引用文件名，首条匹配的规则生效。未匹配时允许读取支持的格式。智能体没有修改或删除本机文件的工具。')+
    form('add-file-rule',field('文件名或后缀',input('pattern','required maxlength="101" placeholder="例如 *.csv 或 客户清单.xlsx"'))+
      field('读取权限',select('access',[['deny','拒绝'],['allow','允许']],'deny')),'添加到首位')+
    (lines?'<table class="settings-table"><thead><tr><th>文件名规则</th><th>读取</th><th>操作</th></tr></thead><tbody>'+lines+'</tbody></table>':notice('尚未添加自定义规则。')))+
    panel('服务目录访问检查',directories),
    bind(){
      ctx.submit('add-file-rule',async d=>{
        const pattern=d.get('pattern').trim();
        if(!new RegExp(fileRulePattern,'u').test(pattern))throw new Error('请输入完整文件名、* 或以 * 开头的文件后缀。');
        if(rules.length>=50)throw new Error('最多可保存 50 条文件规则。');
        if(rules.some(r=>r.pattern.toLowerCase()===pattern.toLowerCase()))throw new Error('已有相同文件名规则。');
        await change([{pattern,access:d.get('access')},...rules]);
      });
      ctx.click('remove-rule',value=>change(rules.filter((_,i)=>i!==Number(value))));
      ctx.click('move-rule',value=>{
        const i=Number(value),next=[...rules];[next[i-1],next[i]]=[next[i],next[i-1]];return change(next);
      });
    }};
}

export async function securitySettings(ctx,sub,p){
  if(sub==='files')return fileRules(ctx,p);
  if(sub==='commands')return {html:nav('返回安全中心','overview')+group('命令安全',
    statusRow('系统命令','此对话仅能调用工作台登记的工具。当前未提供 Shell、Python 或 Git Bash 命令执行入口。')+
    statusRow('工作区工具','启用状态、成员权限和具体工具参数由服务端检查。',link('查看工具','capabilities/catalog')))};
  if(sub==='network')return {html:nav('返回安全中心','overview')+'<div class="settings-preferences" data-runtime-preferences>'+group('连接器访问规则',
    checkbox('agentWebdavAccess','引用 WebDAV 网盘',p.agentWebdavAccess!==false,'允许对话读取工作区已绑定网盘的备份清单。')+
    checkbox('agentFeishuAccess','引用飞书消息',p.agentFeishuAccess!==false,'允许有管理权限的成员在对话中引用已接入的飞书消息。')+
    statusRow('外部网址','对话工具没有通用网址访问能力。模型服务使用部署配置的供应商端点。'))+'</div>',bind:()=>bindRows(ctx)};
  const storage=await load(ctx,'/v1/cloud-assets/status?usage=true');
  const backup=storage.value;
  const transport=new URL(resolveApiUrl('/v1/settings'),location.href);
  const number=(key,title,max,fallback,description)=>settingRow(key,title,input(key,'type="number" step="1" min="1" max="'+max+'" value="'+h(p[key]??fallback)+'"'),description);
  const overview=group('决策与审批',
    choiceRow('agentDecision','工具决策模式',[['confirm','操作需确认'],['read','只读']],p.agentDecision??'confirm',
      '只读模式禁止智能体创建草稿、制作图片或保存记忆。操作需确认模式会在写入前展示确认卡。')+
    checkbox('agentInjectionGuard','工具内容注入防护',p.agentInjectionGuard!==false,
      '本轮含引用资料或已读取工具结果时，模型可总结内容，后续工具请求会被拦截。'))+
    group('沙箱规则',statusRow('文件安全','按文件名或后缀控制对话引用。',nav('管理规则','files'))+
      statusRow('命令安全','查看智能体可以使用的执行入口。',nav('查看命令范围','commands'))+
      statusRow('网络安全','管理智能体可以引用的外部连接器。',nav('管理访问','network')))+
    group('文件备份',(storage.error?danger('备份状态读取失败。'+storage.error):statusRow('工作区网盘',
      (backup.available?'已连接':'未连接')+' · 当前账号已登记 '+(Number(backup.usedBytes)/1048576).toFixed(2)+' MiB。',link('备份与恢复','cloud-assets'))) +
      (backup?.available || p.agentAutoBackup?checkbox('agentAutoBackup','自动备份对话上传的参考图',p.agentAutoBackup===true,'成功上传参考图后复制到已绑定的 WebDAV。已有文件可在备份管理中手动处理。')+
        number('agentBackupTotalMiB','自动备份总量上限（MiB）',10240,256,'已登记的备份均计入用量。')+
        number('agentBackupFileMiB','单个参考图上限（MiB）',10,10,'支持 1 至 10 MiB。') : ''))+
    group('数据保护',statusRow('服务传输',transport.protocol==='https:'?'当前工作区 API 通过 HTTPS 连接。':
      ['127.0.0.1','localhost','[::1]'].includes(transport.hostname)?'当前工作区 API 使用本机 HTTP 回环连接。':'当前工作区 API 使用 HTTP 连接。')+
      checkbox('agentSensitiveGuard','敏感内容保护',p.agentSensitiveGuard!==false,
      '引用资料包含可识别的私钥、Bearer 令牌或 API 密钥时阻止发送。')+
      statusRow('删除保护','撤销已保存的个人记忆时需要再次确认。对话工具没有批量删除权限。'))+
    diagnosticPanel()+group('审计中心',statusRow('工作区审计','企业管理员可查看和导出事件，智能体设置变更会记录变更字段。',nav('查看审计记录','audit')));
  return {html:'<div class="settings-preferences" data-runtime-preferences>'+overview+'</div>',bind(){bindRows(ctx);bindDiagnostic(ctx);}};
}
