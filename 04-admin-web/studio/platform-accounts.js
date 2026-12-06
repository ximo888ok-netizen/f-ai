import { date, field, h, heading, input, panel, select } from './live-ui.js';
import { filterActions, table } from './merchant-ui.js';

const types = {enterprise:'企业账号',personal:'个人账号',agent:'代理账号'};

export async function accountsPage(ctx) {
  const query = (ctx.search.get('query') ?? '').slice(0,254);
  const selected = ctx.search.get('type');
  const type = Object.hasOwn(types,selected) ? selected : '';
  const params = new URLSearchParams({limit:ctx.pageSize,offset:ctx.offset});
  if (query) params.set('query',query);
  if (type) params.set('type',type);
  const records = await ctx.api('/accounts?'+params);
  const filters = '<form class="live-form merchant-filter platform-filter" data-form="account-filter">' +
    field('账号搜索',input('query','type="search" maxlength="254" placeholder="显示名称、账号编号或完整邮箱" value="'+h(query)+'"')) +
    field('账号类型',select('type',[['','全部类型'],...Object.entries(types)],type)) +
    filterActions('查找账号','platform-account-reset',Boolean(query || type)) + '</form>';
  const directory = table('平台账号',['显示名称','账号编号','类型','可用工作区','已停用成员关系','注册时间'],records.items,account=>[
    h(account.displayName),'<code>'+h(account.id)+'</code>',h(types[account.type]),
    h(account.activeWorkspaces),h(account.suspendedWorkspaces),h(date(account.createdAt)),
  ],'暂无匹配的账号。');
  ctx.html(heading('平台账号')+panel('账号目录',filters+directory+ctx.paging(records)));
  ctx.main.querySelector('[data-form=account-filter]')?.addEventListener('submit',event=>{
    event.preventDefault();
    ctx.filters(event.currentTarget);
  });
  ctx.main.querySelector('[data-platform-account-reset]')?.addEventListener('click',()=>ctx.go());
}
