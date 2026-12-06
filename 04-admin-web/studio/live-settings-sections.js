import { action, date, field, form, h, input, item, link, list, notice, panel, path, select } from './live-ui.js';
import { checkbox, bindPreferenceForms, diagnosticPanel, bindDiagnostic } from './live-settings-tools.js';
import { settingsScope } from './live-settings-directory.js';

const tabs=(key,items,current)=>'<nav class="live-row" aria-label="分类">'+items.map(([id,title])=>
  '<a class="smallbtn" href="#settings/'+key+'/'+id+'"'+(id===current?' aria-current="page"':'')+'>'+h(title)+'</a>').join('')+'</nav>';
const simple=html=>({html});
const group=(...items)=>'<div class="live-row">'+items.join('')+'</div>';
const section=(title,content)=>panel(title,content);

async function credits(ctx,tab) {
  const nav=tabs('credits',[['overview','积分概览'],['details','消耗明细']],tab??'overview');
  if(tab==='details'){
    const current=/^\d{1,5}$/.test(ctx.args[2]??'')?Math.min(20000,Number(ctx.args[2])):0;
    const result=await ctx.api('/v1/credits/usage?limit=26&offset='+current*25);
    const rows=result.items.slice(0,25);
    return simple(nav+panel('消耗明细',rows.length?'<table class="settings-table"><thead><tr><th>请求与时间</th><th>积分消耗</th><th>模型</th></tr></thead><tbody>'+
      rows.map(e=>'<tr><td>'+(e.taskId?link(e.reference,'tasks/'+path(e.taskId)):h(e.reference))+'<br>'+h(date(e.createdAt))+'</td><td>'+h(e.amount)+'</td><td>'+h(e.modelId??'系统任务')+'</td></tr>').join('')+'</tbody></table>':notice('暂无积分消耗。'))+
      group(current?link('上一页','settings/credits/details/'+(current-1)):'',result.items.length>25?link('下一页','settings/credits/details/'+(current+1)):''));
  }
  const [wallet,limit]=await Promise.all([ctx.api('/v1/credits/wallet'),ctx.api('/v1/credits/limit')]);
  return simple(nav+panel('积分概览',item('可用积分',wallet.available.toLocaleString('zh-CN'))+
    item('预占积分',wallet.reserved.toLocaleString('zh-CN'))+item('已用额度',limit.spent+' / '+(limit.limit??'不限'))+
    link('积分账户与流水','account')));
}

async function apps(ctx,tab) {
  const nav=tabs('apps',[['workspace','工作区应用'],['third-party','第三方连接']],tab??'workspace');
  if(tab==='third-party'){
    if(!ctx.manager||!ctx.enterprise)return simple(nav+panel('第三方连接',link('查看工作区连接器','capabilities/connections')));
    const records=await ctx.api('/v1/merchant/connections');
    return simple(nav+panel('工作区授权',list(records.items.filter(r=>r.kind!=='model'),r=>item(r.name,r.enabled?'已启用':'已停用'),'暂无已配置的第三方连接。')+
      link('连接器目录','capabilities/connections')));
  }
  const records=await ctx.api('/v1/plugins');
  return simple(nav+panel('工作区应用',list(records.items,r=>item(r.name,(r.enabled?'已启用':'已停用')+' · '+r.capabilities.filter(c=>c.available).length+' 项可用能力'))+
    (ctx.manager?link('管理工作区工具','manager'):'')));
}

async function security(ctx,tab){
  const nav=tabs('security',[['overview','概览'],['files','文件安全'],['audit','审计记录']],tab??'overview');
  if(tab==='files'){
    if(!ctx.manager)return simple(nav+panel('文件安全',notice('目录检查由工作区管理员执行。')+link('查看已授权知识库','resources')));
    const d=await ctx.api('/v1/diagnostics');
    return simple(nav+panel('服务目录访问检查',list(d.directories??[],dir=>item(dir.id,'读取 '+dir.read+' · 写入 '+dir.write),'当前服务未返回目录清单。'))+
      panel('备份与恢复',link('工作区网盘备份','cloud-assets')));
  }
  if(tab==='audit'){
    if(!ctx.manager||!ctx.enterprise)return simple(nav+panel('审计记录',notice('工作区审计记录仅向企业管理员开放。')));
    let cursor='',records=[];
    return {html:nav+panel('最近事件','<div data-audit-list role="status">正在读取…</div>'+group(action('继续读取','audit-more'),action('导出已读取事件','audit-export'))),
      async bind(){
        const read=async()=>{
          const result=await ctx.api('/v1/merchant/audit-events?limit=30'+cursor);
          if(!ctx.active())return;
          records.push(...result.items);
          const last=records.at(-1);
          if(last)cursor='&beforeAt='+path(last.occurredAt)+'&beforeId='+path(last.id);
          const scope=settingsScope();
          scope.querySelector('[data-audit-list]').innerHTML=list(records,r=>item(r.action,r.actorName+' · '+date(r.occurredAt)),'暂无审计事件。');
          scope.querySelector('[data-audit-more]').hidden=!result.hasMore;
          scope.querySelector('[data-audit-export]').hidden=!records.length;
        };
        ctx.click('audit-more',read);
        ctx.click('audit-export',()=>download('工作区审计.json',JSON.stringify(records,null,2)));
        await read();
      }};
  }
  return {html:nav+diagnosticPanel()+panel('文件备份',link('查看备份与恢复','cloud-assets')),bind:()=>bindDiagnostic(ctx)};
}

function download(name,content){
  const url=URL.createObjectURL(new Blob([content],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

async function dataImport(ctx,tab){
  const nav=tabs('import',[['local','导入本地文件'],['computer','其他电脑数据']],tab??'local');
  if(tab==='computer'){
    const sessions=await ctx.api('/v1/auth/sessions',{tenant:false});
    return simple(nav+panel('同账号数据',notice('登录同一工作区后，可访问已同步的对话、知识库和任务。其他电脑的本地文件可复制到此设备后导入。')+
      item('当前有效登录',sessions.items.length+' 个会话')+link('选择本地文件','settings/import/local')+link('管理账号对话记录','settings/agent-history')));
  }
  const bases=await ctx.all('/v1/knowledge/bases');
  if(!ctx.manager||!bases.length)return simple(nav+panel('导入知识库',notice(ctx.manager?'请先建立接收文件的知识库。':'导入知识库文件需要工作区管理权限。')+link('查看知识库','resources/manage')));
  return {html:nav+panel('导入知识库','<form class="live-form" data-form="import-document">'+
    field('目标知识库',select('base',bases.map(base=>[base.id,base.name])))+
    field('文本或 Markdown 文件',input('source','type="file" required accept=".txt,.md,.markdown,text/plain,text/markdown"'))+
    '<output data-import-info role="status"></output><button class="primary" type="submit" disabled>确认导入</button></form>'),
    bind(){
      const form=settingsScope().querySelector('[data-form=import-document]'),info=form.querySelector('output');
      form.elements.source.onchange=()=>{
        const f=form.elements.source.files[0];
        const valid=f&&f.size<=800000&&/\.(txt|md|markdown)$/i.test(f.name);
        form.querySelector('button').disabled=!valid;
        info.textContent=f?(valid?f.name+' · '+Math.ceil(f.size/1024)+' KiB':'请选择 800 KB 以内的文本或 Markdown 文件。'):'';
      };
      ctx.submit('import-document',async data=>{
        const f=data.get('source');
        if(!f?.size||f.size>800000)throw Error('文件大小超出导入范围。');
        const content=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer());
        if(!content.trim()||content.length>200000)throw Error('请导入 1 至 200000 字的 UTF-8 文本。');
        const base=data.get('base'),doc=await ctx.api('/v1/knowledge/bases/'+path(base)+'/documents',{method:'POST',body:{name:f.name.slice(0,200),content}});
        if(ctx.active())ctx.go('resources/'+path(base)+'/'+path(doc.id));
      });
    }};
}

async function dataManagement(ctx,tab='files'){
  const nav=tabs('data',[['files','分享的文件'],['tasks','分享的任务'],['apps','应用'],['archived','归档的任务']],tab);
  if(tab==='archived'){
    const result=await ctx.api('/v1/tasks?archived=true&limit=30');
    return simple(nav+panel('归档的任务',list(result.items,t=>item(t.title||t.capabilityId,date(t.archivedAt),link('查看任务','tasks/'+path(t.id))),'暂无归档内容。')+link('管理归档与恢复','tasks/archived')));
  }
  if(tab==='tasks')return simple(nav+panel('任务分享',notice('在任务记录中打开任务，可查看详情与分享操作。')+link('查看任务记录','tasks')));
  if(tab==='apps')return simple(nav+panel('应用',link('查看已授权应用','settings/apps')));
  return simple(nav+panel('可访问的资料',link('查看与我共享的文件','resources/directory/shared')));
}

async function about(ctx){
  const guide=await ctx.api('/v1/help',{auth:false});
  return {html:panel('寰球 AI 工作台',item('当前服务版本',guide.appVersion?'v'+guide.appVersion:'未知')+
    (guide.revision?item('构建修订',guide.revision):'')+group(action('检查更新','check-version'),
      '<a class="smallbtn" target="_blank" rel="noopener noreferrer" href="https://github.com/ximo888ok-netizen/f-ai/releases">查看发布与下载</a>',
      action('操作指南','open-guide'))+'<output data-version-result role="status"></output><article data-guide-content hidden></article>'),
    bind(){
      ctx.click('open-guide',async()=>{
        const host=settingsScope().querySelector('[data-guide-content]');
        if(!host.hidden){host.hidden=true;return;}
        if(!host.textContent){
          const response=await ctx.api(guide.url,{raw:true,auth:false});
          host.textContent=await response.text();
        }
        host.hidden=false;
      });
      ctx.click('check-version',async()=>{
      const output=settingsScope().querySelector('[data-version-result]');output.textContent='正在查询发布记录…';
      try {
        const result=await ctx.api('/v1/help/releases');
        if(ctx.active())output.textContent=result.latest?(result.updateAvailable?'发现新版本 v'+result.latest+'，可前往发布页下载。':'当前版本已包含最新公开发布 v'+result.latest+'。'):'发布源暂无可核对的版本。';
      }catch{if(ctx.active())output.textContent='无法读取公开发布记录，请打开发布页核对。';}
    });}};
}

export async function settingsSection(ctx,key,tab,p){
  switch(key){
    case 'credits':return credits(ctx,tab);
    case 'apps':return apps(ctx,tab);
    case 'security':return security(ctx,tab);
    case 'import':return dataImport(ctx,tab);
    case 'data':return dataManagement(ctx,tab);
    case 'about':return about(ctx);
    case 'agent':return simple(section('智能体',group(link('智能体运行环境','capabilities/harness'),link('专家与团队','capabilities/experts'),link('技能目录','capabilities/skills'),link('模型与 API','settings/models'))));
    case 'assistant':return simple(section('助理',group(link('打开助理会话','chat/assistant'),link('查看可用渠道与连接器','capabilities/connections'))));
    case 'devices':{
      const data=await ctx.api('/v1/auth/sessions',{tenant:false});
      return simple(panel('账号登录会话',list(data.items,s=>item(s.current?'本次登录':'其他登录','有效至 '+date(s.expiresAt)))+
        notice('同一账号可访问授权工作区。此部署没有设备配对服务。')+link('设置跨设备对话同步','settings/preferences/syncAgentConversations')));
    }
    case 'memory':{
      const records=await ctx.api('/v1/memory?scope=personal&limit=5');
      return {html:panel('记忆与技能',form('memory-preferences',checkbox('cloudMemory','允许助理在确认后保存个人记忆',p.cloudMemory!==false)+
        checkbox('rememberConversations','在当前标签页记住对话',p.rememberConversations!==false)+checkbox('chatSkillShortcuts','对话输入框显示技能快捷入口',p.chatSkillShortcuts!==false)))+
        panel('个人记忆',list(records.items,r=>item(r.content,date(r.createdAt)),'暂无个人记忆。')+
        group(link('管理个人记忆','resources/memory/personal'),ctx.enterprise?link('企业记忆','resources/memory/enterprise'):'',link('管理对话同步','settings/preferences/syncAgentConversations'),link('管理技能','capabilities/installed'))),
        bind:()=>bindPreferenceForms(ctx)};
    }
  }
}
