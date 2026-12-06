import { action, confirmDialog, date, h, item, link, list, notice, panel, path } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { libraryDirectory, libraryTabs } from './library-directory.js';
import { mediaSkillTypes } from './studio-sections.js';

export async function connectedEntries(ctx) {
  const entries = [
    {id:'webdav',name:'WebDAV 网盘',description:'在自己的网盘备份、核验和恢复素材。',route:'cloud-assets',endpoint:'/v1/cloud-assets/status'},
    {id:'feishu',name:'飞书消息',description:'接收工作区私聊消息并在确认后回复。',route:ctx.manager?'feishu':null,endpoint:'/v1/channels/feishu?limit=1'},
    {id:'wechat',name:'微信公众号',description:'通过工作区绑定的公众号处理消息与客服回复。',route:null,endpoint:'/v1/channels/wechat/status'},
    {id:'wecom',name:'企业微信',description:'接收企业应用消息并按工作区配置处理。',route:null,endpoint:'/v1/channels/wecom/status'},
  ];
  const results = await Promise.allSettled(entries.map(e=>ctx.manager || e.id==='webdav' ? ctx.api(e.endpoint) : null));
  return entries.map((entry,index)=>{
    const status=results[index];
    return {...entry,state:status.status==='rejected'?'状态读取失败':status.value===null?'管理员可查看状态':status.value.available?'已接入':'待配置'};
  });
}

export async function capabilityCenter(ctx) {
  const tab = ctx.args[0] ?? 'experts';
  if (tab === 'markets') return (await import('./live-skill-markets.js')).skillMarkets(ctx,ctx.args[1]);
  if (tab === 'workbenches') return (await import('./capability-workbenches.js')).workbenchMarket(ctx);
  if (tab === 'harness') return (await import('./live-harness-plugins.js')).harnessPlugins(ctx);
  if (tab === 'catalog') return (await import('./capability-catalog.js')).capabilityCatalog(ctx);
  if (tab === 'mine' || tab === 'installed') return (await import('./capability-owned.js')).ownedDirectory(ctx,tab==='installed');
  if (tab === 'favorites') {
    const {capabilityFavorites} = await import('./live-catalog.js');
    return capabilityFavorites(ctx);
  }
  if (tab === 'skills' && Object.hasOwn(mediaSkillTypes,ctx.args[1])) {
    const { showMediaSkills } = await import('./media-skill-call.js');
    const header = '<div class="lib-top">' + libraryTabs('skills') + link('返回技能目录','capabilities/skills') + '</div>';
    return showMediaSkills({...ctx, html:body => ctx.html('<section class="lib-directory" aria-label="能力中心">' +
      header + body + '</section>')},ctx.args[1],ctx.args[2]);
  }
  if (tab !== 'connections') return libraryDirectory(ctx, tab === 'skills' ? 'skills' : 'experts');
  const entries = await connectedEntries(ctx);
  if (!ctx.active()) return;
  if (ctx.args[1]) {
    const entry=entries.find(e=>e.id===ctx.args[1]);
    if(!entry)throw new Error('找不到这个连接器。');
    const configurable=ctx.manager && ctx.enterprise && ['webdav','feishu'].includes(entry.id);
    const bindings=configurable?(await ctx.api('/v1/merchant/connections')).items.filter(e=>e.kind===entry.id):[];
    const inbox=ctx.manager && ['wechat','wecom'].includes(entry.id) ? await ctx.api('/v1/channels/'+entry.id+'/inbox?limit=10') : null;
    if(!ctx.active())return;
    ctx.html('<section class="lib-directory">'+link('返回连接器','capabilities/connections')+
      '<article class="card live-panel"><h1>'+h(entry.name)+'</h1>'+notice(entry.description)+notice(entry.state)+
      (entry.route?link('打开'+entry.name,entry.route):'')+
      (entry.state==='已接入'?link('进入工作区助理','chat/assistant'):'')+'</article>'+
      (configurable?panel('工作区连接',list(bindings,b=>item(b.name,b.enabled?'已启用':'已停用',
        (b.canCheck?action('测试连接','check-binding',b.id):'')+
        (b.enabled || b.canEnable?action(b.enabled?'停用连接':'启用连接','toggle-binding',b.id):notice('请先测试连接。'))),
        '部署方尚未为当前工作区配置该服务。')):'')+
      (inbox?panel('最近收到的消息',list(inbox.items,m=>item(date(m.createdAt),m.content),'暂无消息。')):'')+'</section>');
    const endpoint=id=>'/v1/merchant/connections/'+entry.id+'/'+path(id);
    ctx.click('check-binding',async id=>{
      const result=await ctx.api(endpoint(id)+'/check',{method:'POST'});
      ctx.notify(result.checkState==='reachable'?'连接测试通过。':'连接测试未通过。');
      ctx.reload();
    });
    ctx.click('toggle-binding',async id=>{
      const binding=bindings.find(b=>b.id===id);
      if(!binding || !await confirmDialog('更改工作区连接', (binding.enabled?'停用':'启用')+'「'+binding.name+'」？'))return;
      await ctx.api(endpoint(id),{method:'PUT',body:{enabled:!binding.enabled,revision:binding.revision}});ctx.reload();
    });
    return;
  }
  ctx.html('<section class="studio-directory lib-directory"><h1 class="lib-sr">能力中心</h1><div class="lib-top">' +
    libraryTabs(tab) + '<div class="lib-tools"><label class="lib-search">' + studioIcon('search') +
    '<input type="search" aria-label="搜索连接器" placeholder="搜索连接器"></label></div></div>' +
    '<div class="lib-connections-title"><h2>工作区连接器</h2><div class="lib-filters"><label><input type="checkbox" data-connected-only> 仅已接入</label></div></div>'+
    '<div class="lib-connections">' + entries.map(entry => '<a class="card lib-connection" data-connected="'+(entry.state==='已接入')+'" href="#capabilities/connections/' + entry.id +
      '"><span class="lib-avatar">'+studioIcon(({webdav:'data',feishu:'service',wechat:'service',wecom:'members'})[entry.id])+'</span>'+
      '<div><h3>'+h(entry.name)+'</h3><p>'+h(entry.description)+'</p><small>'+h(entry.state)+'</small></div>'+studioIcon('arrow')+'</a>').join('') +
    '</div><p class="live-muted" data-directory-empty hidden>没有符合条件的连接器。</p></section>');
  const root = document.querySelector('.studio-directory');
  const input = root.querySelector('input');
  const only=root.querySelector('[data-connected-only]');
  function filter() {
    const query = input.value.trim().toLowerCase();
    const cards = [...root.querySelectorAll('.lib-connection')];
    for (const card of cards) card.hidden = !card.textContent.toLowerCase().includes(query) || (only.checked && card.dataset.connected!=='true');
    root.querySelector('[data-directory-empty]').hidden = cards.some(card => !card.hidden);
  }
  input.oninput=only.onchange=filter;
}
