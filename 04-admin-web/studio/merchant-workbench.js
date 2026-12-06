import { h, link } from './live-ui.js';
import { studioFeatureDirectory } from './studio-feature-directory.js';
import { formShortcut, sectionTitle } from './merchant-ui.js';
import { workbenchHref } from './studio-session.js';
import { bindCsShopsPanel, csShopsPane } from './cs-shops-panel.js';
import { bindShopPane, shopPane } from './desk-shops.js';

const ownershipNames={'workspace-config':'企业配置','shared-business':'企业共享业务',personal:'成员账号',submitted:'主动交审或共享'};
const legacy=new Set(['data','data/files','image-plans']);
const frequent=['desk/image','desk/video','models','team','resources','projects','settings/feedback','library','assets','inbox','drafts'];
const visibleEntries=studioFeatureDirectory.filter(e=>!legacy.has(e.route)).sort((a,b)=>{
  const rank=e=>frequent.includes(e.route)?frequent.indexOf(e.route):frequent.length;return rank(a)-rank(b);
});
const unavailable=(result)=>result.status==='rejected' ?
  (result.reason?.status===403?'无权限读取': '读取失败，可重新读取') : '未返回此功能组';

function featureState(entry, policies, catalog) {
  if(!entry.pluginId)return '';
  const policy=policies.status==='fulfilled' && policies.value.items.find(p=>p.id===entry.pluginId);
  const plugins=catalog.status==='fulfilled' ? [...catalog.value.items,catalog.value.models] : [];
  const group=plugins.find(p=>p?.id===entry.pluginId);
  const capabilities=group?.capabilities.filter(c=>!entry.capabilityId || c.id===entry.capabilityId);
  const usable=capabilities?.filter(c=>c.available).length;
  const gate=policy?(policy.platformDisabled?'平台已暂停':policy.enabled?(policy.mode==='trial'?'企业试用':'企业开启'):'企业停用'):unavailable(policies);
  const setup=policy?(policy.provisioned?'组内有已配置服务':'组内服务未配置'):unavailable(policies);
  const member=!group?unavailable(catalog):(!group.enabled?'当前账号未开放':!capabilities.length?'未登记能力':
    entry.capabilityId?(usable?'该能力可用':'该能力不可用'):'组内 '+usable+'/'+capabilities.length+' 项可用');
  return '<dl class="governance-state">'+[['企业策略',gate],['服务配置',setup],['当前账号',member]].map(([k,v])=>
    '<div><dt>'+k+'</dt><dd>'+h(v)+'</dd></div>').join('')+'</dl>';
}

export async function workbenchPage(ctx) {
  const [policies,catalog]=await Promise.allSettled([ctx.api('/v1/merchant/features'),ctx.api('/v1/plugins')]);
  if(!ctx.active())return;
  ctx.html(sectionTitle('前台功能查找','核对数据归属和管理范围，或以当前账号打开前台。')+
    '<div class="merchant-directory-search"><label class="merchant-surface-search">查找功能<input type="search" data-surface-search placeholder="搜索生图、反馈、设备连接等"></label>'+
    '<label>数据归属<select data-ownership><option value="">全部</option>'+
    Object.entries(ownershipNames).map(([id,label])=>'<option value="'+id+'">'+label+'</option>').join('')+
    '</select></label><button type="button" class="smallbtn" data-dir-retry>重新读取</button></div>'+
    '<p data-dir-status role="status"></p><div data-feature-results></div><div class="live-row" data-dir-paging></div>');
  const root=document.querySelector('#merchantContent'), search=root.querySelector('[data-surface-search]'),owner=root.querySelector('[data-ownership]');
  let offset=0;
  function draw(){
    if(!ctx.active())return;
    const q=search.value.trim().toLowerCase(),size=12;
    const matches=visibleEntries.filter(e=>(!owner.value||e.ownership===owner.value)&&
      (!q||[e.label,e.route,e.managementDescription,ownershipNames[e.ownership]].join(' ').toLowerCase().includes(q)));
    root.querySelector('[data-dir-status]').textContent=matches.length?'共 '+matches.length+' 项 · 第 '+(offset/size+1)+' 页':'没有匹配的功能。';
    root.querySelector('[data-feature-results]').innerHTML=matches.slice(offset,offset+size).map(e=>
      '<article class="card governance-feature"><div class="governance-feature-heading"><h2>'+h(e.label)+'</h2><small data-ownership-kind="'+h(e.ownership)+'">'+ownershipNames[e.ownership]+'</small></div><p>'+h(e.managementDescription)+'</p>'+
      featureState(e,policies,catalog)+'<div class="live-row">'+(e.managementRoute?link('前往管理',
        e.managementRoute==='features' && e.pluginId?'features/'+e.pluginId:e.managementRoute):'')+
      '<a class="smallbtn" href="'+h(workbenchHref(e.route))+'" aria-label="'+h(e.label)+'">打开工作台 <span aria-hidden="true">↗</span></a></div></article>').join('');
    root.querySelector('[data-dir-paging]').innerHTML=(offset?'<button class="smallbtn" type="button" data-shift="-12">上一页</button>':'')+
      (offset+size<matches.length?'<button class="smallbtn" type="button" data-shift="12">下一页</button>':'');
  }
  const reset=()=>{offset=0;draw();};
  search.addEventListener('input',reset);owner.addEventListener('change',reset);
  root.querySelector('[data-dir-paging]').onclick=e=>{const button=e.target.closest('[data-shift]');if(button){offset+=Number(button.dataset.shift);draw();}};
  ctx.click('dir-retry',ctx.reload);draw();
}

export async function shopsPage(ctx) {
  const directory = await ctx.api('/v1/desk-shops');
  if (!ctx.active()) return;
  ctx.html(sectionTitle('店铺管理', '三平台（拼多多/抖店/千牛）独立登录与企业店铺档案。',ctx.workspace.role === 'owner' ? formShortcut('新建店铺','shop-add') : '') +
    '<div class="scene-desk merchant-shop-surface" data-scene-kind="operations">' + csShopsPane() + '<div style="margin-top:14px">' + shopPane(ctx, directory, 'commerce') + '</div></div>');
  bindCsShopsPanel(ctx);
  bindShopPane(ctx, directory);
}
