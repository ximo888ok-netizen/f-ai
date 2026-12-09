import { bindSettingsDrawer } from './studio-menus.js';
import { studioConfig } from './studio-session.js';
import { describeError } from './studio-errors.js';
import { shortcutEnabled } from './live-settings-shortcuts.js';
import { h, item, list, notice } from './live-ui.js';

export function bindAccountMenu(onError) {
  const trigger = document.querySelector('#profile');
  const panel = document.querySelector('#account-menu');
  const name = panel.querySelector('[data-account-name]');
  const scope = panel.querySelector('[data-account-scope]');
  const merchant = panel.querySelector('[data-merchant-entry]');
  if (merchant) merchant.href = studioConfig().merchantUrl || '/merchant';
  const close = bindSettingsDrawer(panel);
  document.querySelector('#guestSettings')?.remove();
  const logout = panel.querySelector('[data-account-logout]');
  let current;
  scope.insertAdjacentHTML('afterend','<a href="#settings/profile">个人主页</a>');
  scope.closest('section').insertAdjacentHTML('beforeend',
    '<details data-account-growth><summary>成长记录</summary><div data-growth-body role="status"></div></details>'+
    '<details data-account-fuel><summary>积分加油站</summary><div data-fuel-body role="status"></div></details>');
  const about=panel.querySelector('[data-about]');
  about.insertAdjacentHTML('afterend','<a href="#settings/about" data-account-only hidden>版本与更新</a>');
  function bindActivity(selector,render) {
    const toggle=panel.querySelector(selector),body=toggle.querySelector('div');
    toggle.addEventListener('toggle',async()=>{
      const ctx=current;
      if(!toggle.open||!ctx?.account)return;
      body.textContent='正在读取…';
      try {
        const html=await render(ctx);
        if(ctx===current&&toggle.open)body.innerHTML=html;
      } catch(error){if(ctx===current&&toggle.open)body.textContent=describeError(error);}
    });
  }
  bindActivity('[data-account-growth]',async ctx=>{
    const {items}=await ctx.api('/v1/settings/activity');
    const sum=items.reduce((count,d)=>count+d.complete,0);
    return notice('近一年共有 '+items.length+' 个任务活跃日，已完成 '+sum+' 个任务。按 UTC 日期统计。')+
      '<div style="max-height:12rem;overflow:auto">'+list(items,d=>item(d.day,d.tasks+' 个任务 · 已完成 '+d.complete),'暂无任务活动。')+'</div>';
  });
  bindActivity('[data-account-fuel]',async ctx=>{
    const [wallet,entries]=await Promise.all([ctx.api('/v1/credits/wallet'),ctx.api('/v1/credits/ledger?limit=5')]);
    const incoming=entries.items.filter(e=>e.operation==='credit'||e.operation==='transfer_in');
    return item('当前可用',wallet.available+' 积分')+
      (incoming.length?notice('最近流水中的入账 · '+incoming.map(e=>'+'+e.amount).join('、')):'')+
      '<a href="#account">'+h(wallet.localTestFunding?'打开本机测试积分账户':'查看积分流水')+'</a>';
  });
  document.addEventListener('keydown',event=>{
    if(current?.account && event.key===',' && (event.ctrlKey||event.metaKey) && !event.altKey && !event.shiftKey &&
      !event.isComposing && !document.querySelector('dialog[open]') && shortcutEnabled(current,'settings')){
      event.preventDefault();current.go('settings');
    }
  });

  panel.addEventListener('toggle', async event => {
    const ctx = current;
    if (event.newState !== 'open' || !ctx?.account) return;
    const balance = panel.querySelector('[data-account-balance]');
    balance.textContent = '正在读取余额…';
    try {
      const wallet = await ctx.api('/v1/credits/wallet');
      if (ctx === current) balance.textContent = wallet.available.toLocaleString('zh-CN') + ' 可用积分';
    } catch (error) {
      if (ctx === current) balance.textContent = describeError(error);
    }
  });

  logout.addEventListener('click', async () => {
    if (!current?.account) return;
    logout.disabled = true;
    try {
      await current.logout();
    } catch (error) {
      onError(error);
    } finally {
      logout.disabled = false;
    }
  });

  return (ctx, role) => {
    current = ctx;
    for(const details of panel.querySelectorAll('details')){details.open=false;details.querySelector('[role=status]')?.replaceChildren();}
    close();
    for (const section of panel.querySelectorAll('[data-account-only]')) section.hidden = !ctx.account;
    panel.querySelector('[data-manager-tools]').hidden = !ctx.manager;
    if (merchant) merchant.hidden = !(ctx.account && ctx.enterprise && ctx.manager);
    trigger.hidden = !ctx.account;
    trigger.dataset.initial = Array.from(ctx.account?.displayName ?? '')[0] ?? '';
    name.textContent = ctx.account?.displayName ?? '';
    trigger.querySelector('.account-avatar').textContent = trigger.dataset.initial;
    trigger.querySelector('.account-name').textContent = ctx.workspace?.name ?? '';
    trigger.querySelector('.account-sub').textContent = [name.textContent, role].filter(Boolean).join(' · ');
    trigger.title = [ctx.account?.displayName, ctx.workspace?.name].filter(Boolean).join(' · ');
    scope.textContent = ctx.workspace ? ctx.workspace.name + ' · ' + role : '';
  };
}
