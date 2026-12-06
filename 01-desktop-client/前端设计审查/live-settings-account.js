import { checkbox } from './live-settings-tools.js';
import { settingsScope } from './live-settings-directory.js';
import { date, generationModeTabs, h, link, notice, panel, path } from './live-ui.js';

const number = value => Number(value).toLocaleString('zh-CN');
const deviceEndpoint = '/v1/auth/mobile-access';

export async function deviceSettings(ctx) {
  const {enabled,available} = await ctx.api(deviceEndpoint,{tenant:false});
  const message = available ? '移动设备登录同一账号后，可查看已授权工作区的任务、分组、已同步会话和产物。关闭后，已连接的移动会话会立即失效。' :
    '当前使用仅限本机访问的服务。连接已部署的用户 API 后，可在手机上查看同账号的任务、分组、会话和产物。';
  const control = checkbox('mobileAccess','允许移动设备远程连接',enabled,message);
  let address = '';
  if (available && location.protocol === 'https:') address = new URL('/studio/mobile-companion.html',location.origin).href;
  return {html:'<section class="card live-panel settings-group">'+control+
    (available ? '<p class="live-muted" data-mobile-guide'+(enabled?'':' hidden')+'>'+
      (address ? '在手机浏览器打开 <a href="'+h(address)+'" target="_blank" rel="noopener noreferrer">'+h(address)+'</a>。' :
        '在手机浏览器打开已部署的用户网页版地址，加上 /studio/mobile-companion.html 后登录。')+'</p>' : '')+'</section>',
    bind(){
      const scope = settingsScope();
      const input = scope.querySelector('[name=mobileAccess]');
      input.setAttribute('role','switch');
      input.disabled = !available;
      input.addEventListener('change',async () => {
        const next = input.checked;
        input.disabled = true;
        try {
          const saved = await ctx.api(deviceEndpoint,{method:'PUT',body:{enabled:next},tenant:false});
          if (!ctx.active()) return;
          input.checked = saved.enabled;
          scope.querySelector('[data-mobile-guide]').hidden = !saved.enabled;
        } catch(error) {
          if (!ctx.active()) return;
          input.checked = !next;
          ctx.notify(error.message,'error');
          ctx.reload();
        } finally { if(ctx.active()) input.disabled = false; }
      },{signal:ctx.signal});
    }};
}

function portal(label, url) {
  if (url) return '<a class="smallbtn" data-billing-portal href="'+h(url)+'" target="_blank" rel="noopener noreferrer">'+h(label)+'</a>';
  return '<button class="smallbtn" type="button" disabled>'+h(label)+'</button>';
}

async function usage(ctx) {
  const current = /^\d{1,5}$/.test(ctx.args[2] ?? '') ? Math.min(40000,Number(ctx.args[2])) : 0;
  const {items} = await ctx.api('/v1/credits/usage?limit=26&offset='+current*25);
  return panel('消耗明细',items.length?'<div class="account-usage-scroll"><table class="settings-table"><thead><tr><th>请求与时间</th><th>积分消耗</th><th>模型</th></tr></thead><tbody>'+
    items.slice(0,25).map(e=>'<tr><td>'+(e.taskId?link(e.requestName,'tasks/'+path(e.taskId)):h(e.requestName))+'<br><small>'+h(date(e.createdAt))+
      '</small></td><td>−'+h(number(e.amount))+'</td><td>'+h(e.modelId ?? '未记录模型')+'</td></tr>').join('')+'</tbody></table></div>':notice('暂无积分消耗。'))+
    '<div class="live-row">'+(current?link('上一页','settings/credits/details/'+(current-1)):'')+
    (current<40000&&items.length>25?link('下一页','settings/credits/details/'+(current+1)):'')+'</div>';
}

export async function creditSettings(ctx,sub) {
  const details = sub === 'details';
  const nav = generationModeTabs('积分',[['overview','settings/credits/overview','积分概览'],['details','settings/credits/details','消耗明细']],details?'details':'overview');
  const data = await ctx.api('/v1/credits/membership');
  const unavailable = [!data.upgradeUrl && '在线升级',!data.purchaseUrl && '在线购买'].filter(Boolean);
  const note = unavailable.length ? notice('当前部署未开通'+unavailable.join('和')+'。') : '';
  const summary = '<section class="card live-panel account-plan"><div class="account-plan-stats"><div><span>当前套餐</span><strong>'+h(data.plan)+'</strong>'+
    (data.expiresAt?notice('有效至 '+date(data.expiresAt)):'')+portal('升级套餐',data.upgradeUrl)+'</div>'+
    '<div><span>可用积分</span><strong>'+h(number(data.available))+'</strong>'+portal('购买积分',data.purchaseUrl)+'</div></div>'+note+'</section>';
  const bind = () => {
    let opened = false;
    for (const a of settingsScope().querySelectorAll('[data-billing-portal]')) {
      a.addEventListener('click',()=>{opened=true;},{signal:ctx.signal});
    }
    window.addEventListener('focus',()=>{if(opened && ctx.active()){opened=false;ctx.reload();}},{signal:ctx.signal});
  };
  if (details) return {html:summary+nav+await usage(ctx),bind};
  const amounts = [['套餐基础积分',data.base],['平台奖励积分',data.reward]];
  if (data.unclassified) amounts.push(['未分类积分',data.unclassified]);
  const categories = amounts.map(([name,amount])=>'<div class="account-credit-category"><span>'+h(name)+'</span><strong>'+h(number(amount))+'</strong>'+
    '<progress aria-label="'+h(name)+'占总余额比例" max="'+h(data.balance||1)+'" value="'+h(amount)+'"></progress></div>').join('');
  return {html:summary+nav+panel('积分概览','<div class="account-credit-categories">'+categories+'</div><div class="account-credit-footer">'+
    notice('总余额 '+number(data.balance)+(data.balance?' · 可用占比 '+(100*data.available/data.balance).toLocaleString('zh-CN',{maximumFractionDigits:1})+'%':'')+' · 已预占 '+number(data.reserved)+' · 累计消耗 '+number(data.spent)+
      (data.spendingLimit!==null?' · 消费上限 '+number(data.spendingLimit):''))+
    (data.updatedAt?notice('最近变动 '+date(data.updatedAt)):'')+link('查看积分账户与流水','account')+'</div>'),bind};
}
