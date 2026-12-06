import { reviewOutcome, reviewScope, reviewStates } from './live-draft-review.js';
import { action, date, field, form, h, item, link, list, notice, panel, path, result, select, textarea } from './live-ui.js';
import { listPage, paging, sectionTitle, table } from './merchant-ui.js';

const endpoint = '/v1/merchant/draft-reviews';
const filters = [...Object.entries(reviewStates), ['all', '全部状态']];
const empty = { pending: '当前没有待审核的商品草稿。', approved: '当前没有已通过的商品草稿。',
  returned: '当前没有已退回的商品草稿。', all: '当前没有送审记录。' };

function snapshotDetails(snapshot) {
  const sku = [snapshot, ...snapshot.variants];
  return '<details><summary>查看送审商品资料</summary>' + notice('商品类目 · ' + (snapshot.category || '未填写')) +
    '<strong>商品描述</strong>' + result(snapshot.description || '未填写') +
    table('送审商品规格', ['规格', '商家 SKU', '售价', '库存'], sku, value => [
      h(value.specification || '未填写'), h(value.sku || '未填写'),
      value.priceMinor == null ? '未填写' : '¥' + (value.priceMinor / 100).toFixed(2), h(value.stock ?? '未填写'),
    ]) + '</details>';
}

function decisionForm(id) {
  return form('decide-review-' + id,
    field('审核结论', select('status', [['', '请选择'], ['approved', '通过'], ['returned', '退回']], '', 'required')) +
    field('审核理由（退回时必填）', textarea('reason', 'maxlength="1000" rows="3"')), '保存审核结论');
}

function reviewItem(review, showLink) {
  return item(review.snapshot.title,
    reviewStates[review.status] + ' · 版本 ' + review.revision + ' · ' + review.submitterName + ' · ' + date(review.submittedAt),
    (showLink ? link('查看送审版本', 'draft-reviews/' + path(review.id)) : '') + snapshotDetails(review.snapshot) +
    (review.status === 'pending' ? decisionForm(review.id) : reviewOutcome(review)));
}

function bindDecision(ctx, review, onSaved) {
  if (review.status !== 'pending') return;
  ctx.form('decide-review-' + review.id, async data => {
    const decision = data.get('status');
    const reason = data.get('reason').trim();
    if (decision === 'returned' && !reason) throw new Error('请填写退回理由。');
    const updated = await ctx.api(endpoint + '/' + path(review.id), { method: 'PATCH', body: { status: decision, ...(reason ? { reason } : {}) } });
    if (!ctx.active()) return;
    ctx.notify('版本 ' + updated.revision + ' ' + reviewStates[updated.status]);
    onSaved();
  });
}

export async function draftReviewsPage(ctx) {
  const selected = ctx.args[0];
  if (selected && !Object.hasOwn(empty, selected)) {
    const review = await ctx.api(endpoint + '/' + path(selected));
    if (!ctx.active()) return;
    ctx.html(sectionTitle('商品草稿审核', reviewScope, link('返回送审记录', 'draft-reviews')) +
      panel('送审版本', reviewItem(review, false)));
    bindDecision(ctx, review, ctx.reload);
    return;
  }
  const status = Object.hasOwn(empty, selected) ? selected : 'pending';
  const start = Number(ctx.args[1] ?? 0);
  const offset = Number.isSafeInteger(start) && start >= 0 && start <= 1000000 ? start : 0;
  const destination = (filter, page = 0) => 'draft-reviews' + (filter === 'pending' && !page ? '' : '/' + filter + (page ? '/' + page : ''));
  const records = await listPage(ctx, endpoint, offset, { status: status === 'all' ? '' : status });
  if (!ctx.active()) return;
  ctx.html(sectionTitle('商品草稿审核', reviewScope, action('刷新', 'refresh-draft-reviews')) +
    panel('送审记录', field('审核状态', select('review-status', filters, status)) +
    list(records.items, review => reviewItem(review, true), empty[status]) +
    paging(records, 'draft-review-page')));
  const filter = document.querySelector('#merchantContent [name="review-status"]');
  filter.onchange = () => ctx.go(destination(filter.value));
  ctx.click('refresh-draft-reviews', ctx.reload);
  ctx.click('draft-review-page', value => ctx.go(destination(status, Number(value))));
  for (const review of records.items) bindDecision(ctx, review, () => ctx.go(destination(status)));
}
