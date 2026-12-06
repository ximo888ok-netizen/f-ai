import { action, date, field, form, generationModeTabs, h, input, item, link, list, notice, panel, path, select } from './live-ui.js';
import { actionPanel, statusRow } from './live-settings-controls.js';
import { memorySettings } from './live-settings-memory.js';
import { connectedEntries } from './live-capability-center.js';
import { settingsScope } from './live-settings-directory.js';

const tabs=(key,items,current)=>generationModeTabs('分类',items.map(([id,title])=>[id,'settings/'+key+'/'+id,title]),current);
const simple=html=>({html});
const group=(...items)=>'<div class="live-row">'+items.join('')+'</div>';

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

async function auditSettings(ctx){
    const nav=link('返回安全中心','settings/security');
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
  if(!ctx.manager||!bases.length)return simple(nav+actionPanel('导入知识库',link('查看知识库','resources/manage'),ctx.manager?'请先建立接收文件的知识库。':'导入知识库文件需要工作区管理权限。'));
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
  if(tab==='tasks')return simple(nav+actionPanel('任务分享',link('查看任务记录','tasks'),'在任务记录中打开任务，可查看详情与分享操作。'));
  if(tab==='apps')return simple(nav+actionPanel('应用',link('查看已授权应用','settings/apps')));
  return simple(nav+actionPanel('可访问的资料',link('查看与我共享的文件','resources/directory/shared')));
}

async function about(ctx){
  const guide=await ctx.api('/v1/help',{auth:false});
  const external=(label,url)=>'<a class="smallbtn" target="_blank" rel="noopener noreferrer" href="'+h(url)+'">'+h(label)+'</a>';
  const links=guide.links??{};
  const contacts=guide.contacts??[];
  const policies=group(...[['privacy','隐私政策'],['terms','服务协议']].filter(([key])=>links[key]).map(([key,label])=>external(label,links[key])));
  return {html:panel('版本信息',statusRow('当前版本',guide.appVersion?'v'+guide.appVersion:'版本信息不可用',action('检查更新','check-version'))+
    (guide.revision?item('构建修订',guide.revision):'')+'<output data-version-result role="status"></output>')+
    panel('关于寰球 AI',group(external('项目信息',links.website??'https://github.com/ximo888ok-netizen/f-ai'),
      external('发布与下载','https://github.com/ximo888ok-netizen/f-ai/releases'))+policies)+
    (contacts.length?panel('官方联系渠道','<div class="settings-contact-list">'+contacts.map(c=>'<figure><img loading="lazy" referrerpolicy="no-referrer" src="'+
      h(c.qrImage)+'" alt="'+h(c.name)+'二维码"><figcaption>'+(c.url?external(c.name,c.url):h(c.name))+'</figcaption></figure>').join('')+'</div>'):''),
    bind(){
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
    case 'credits':return (await import('./live-settings-account.js')).creditSettings(ctx,tab);
    case 'apps':return apps(ctx,tab);
    case 'security':return tab==='audit'?auditSettings(ctx):(await import('./live-settings-runtime.js')).securitySettings(ctx,tab,p);
    case 'import':return dataImport(ctx,tab);
    case 'data':return dataManagement(ctx,tab);
    case 'about':return about(ctx);
    case 'agent':return (await import('./live-settings-runtime.js')).agentSettings(ctx,p);
    case 'assistant':{
      const channels=(await connectedEntries(ctx)).filter(entry=>entry.id!=='webdav');
      return simple(actionPanel('助理会话',link('打开工作区助理','chat/assistant'))+
        panel('消息渠道',channels.map(c=>statusRow(c.name,c.state,link('查看接入','capabilities/connections/'+c.id))).join('')));
    }
    case 'devices':return (await import('./live-settings-account.js')).deviceSettings(ctx,p);
    case 'memory':return memorySettings(ctx,p);
  }
}
