import { action, confirmDialog, date, h, item, list, notice, panel, result } from './live-ui.js';
import { describeError } from './studio-errors.js';

export const reviewStates = { pending: '待审核', approved: '已通过', returned: '已退回' };
export const reviewScope = '审核范围包括标题、类目、商品描述、规格、SKU、售价和库存。图片仅在个人草稿中查看。';

export function reviewOutcome(review) {
  if (!review.reviewedAt) return '';
  return notice('审核人 ' + review.reviewerName + ' · ' + date(review.reviewedAt)) + (review.reason ? result(review.reason) : '');
}

export function draftReviewPanel(draft) {
  return panel('企业审核', '<div data-draft-review-panel>' + notice(reviewScope) +
    action('刷新审核记录', 'refresh-draft-reviews') +
    '<button class="primary" type="button" data-send-draft-review hidden>' + h('送审已保存版本 ' + draft.revision) + '</button>' +
    '<p class="live-muted" data-draft-review-status role="status"></p><div data-draft-review-history></div></div>');
}

export async function bindDraftReviews(ctx, draft, endpoint) {
  const box = document.querySelector('[data-draft-review-panel]');
  const history = box.querySelector('[data-draft-review-history]');
  const status = box.querySelector('[data-draft-review-status]');
  const submit = box.querySelector('[data-send-draft-review]');
  let sequence = 0;
  async function load() {
    const current = ++sequence;
    const active = () => ctx.active() && current === sequence;
    try {
      status.textContent = '正在读取审核记录…';
      const items = await ctx.all(endpoint);
      if (!active()) return;
      submit.hidden = items.some(review => review.revision === draft.revision);
      status.textContent = submit.hidden ? '已保存版本 ' + draft.revision + ' 已送审。保存新版本后可再次送审。' :
        '请先保存需要送审的修改。';
      history.innerHTML = list(items, review => item('版本 ' + review.revision + ' · ' + review.snapshot.title,
        reviewStates[review.status] + ' · 提交于 ' + date(review.submittedAt), reviewOutcome(review)), '暂无审核记录。');
    } catch (error) {
      if (active()) status.textContent = '审核记录读取失败。' + describeError(error);
    }
  }
  ctx.click('refresh-draft-reviews', load);
  ctx.click('send-draft-review', async () => {
    const confirmed = await confirmDialog('送审版本 ' + draft.revision,
      '企业所有者和管理员可查看这次保存的商品资料。' + reviewScope, '确认送审');
    if (!confirmed || !ctx.active()) return;
    const review = await ctx.api(endpoint, { method: 'POST', body: { revision: draft.revision } });
    if (!ctx.active()) return;
    submit.hidden = true;
    ctx.notify('版本 ' + review.revision + ' 已送审');
    await load();
  });
  await load();
}
