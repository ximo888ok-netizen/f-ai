import { action, date, field, form, h, notice, panel, select, textarea } from './live-ui.js';
import { rowActions, sectionTitle } from './merchant-ui.js';

export async function feedbackPage(ctx) {
  const state = ctx.state.feedbackState ?? 'pending';
  const offset = ctx.state.feedbackOffset ?? 0, limit = 15;
  const query = new URLSearchParams({limit, offset});
  if (state !== 'all') query.set('state',state);
  const {items,hasMore} = await ctx.api('/v1/merchant/feedback?' + query);
  if (!ctx.active()) return;
  const records = items.map((f,i) => '<article class="live-item"><strong>' +
    h(f.category === 'issue' ? '使用问题' : '功能建议') + '</strong>' +
    notice(f.memberName + ' · ' + date(f.createdAt)) + '<p>' + h(f.message) + '</p>' +
    (f.merchantReply ? '<strong>已回复</strong>' + notice(date(f.repliedAt)) + '<p>' + h(f.merchantReply) + '</p>' :
      '<details><summary>回复成员</summary>' + form('respond-' + i, field('回复内容', textarea('message','required maxlength="4000"')), '发送回复') + '</details>') +
    '</article>').join('');
  ctx.html(sectionTitle('意见反馈', '成员主动发给本企业的反馈。', action('重新读取','refresh-feedback')) +
    panel('反馈记录', '<label>处理状态' + select('feedbackState',[['pending','待回复'],['replied','已回复'],['all','全部']],state) +
    '</label>' + (records || notice(state === 'pending' ? '暂无待回复的反馈。' : state === 'replied' ? '暂无已回复的反馈。' : '还没有成员发给商家的反馈。')) +
    rowActions(offset ? action('上一页','feedback-prev') : '', hasMore ? action('下一页','feedback-next') : '')));
  const filter = document.querySelector('#merchantContent [name=feedbackState]');
  filter.onchange = () => { ctx.state.feedbackState=filter.value; ctx.state.feedbackOffset=0; ctx.reload(); };
  ctx.click('refresh-feedback',ctx.reload);
  ctx.click('feedback-prev', () => { ctx.state.feedbackOffset=Math.max(0,offset-limit); ctx.reload(); });
  ctx.click('feedback-next', () => { ctx.state.feedbackOffset=offset+limit; ctx.reload(); });
  items.forEach((record,i) => ctx.form('respond-' + i, async data => {
    const message=data.get('message').trim();
    if (!message) throw new Error('请填写回复内容。');
    await ctx.api('/v1/merchant/feedback/'+encodeURIComponent(record.memberId)+'/'+encodeURIComponent(record.id)+'/reply',
      {method:'PUT',body:{message}});
    ctx.complete('回复已发送，成员可在前台意见反馈中查看。');
  }));
}
