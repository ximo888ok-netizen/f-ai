import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { ApiError, array, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { lockDraft } from './listing-drafts.js';
import { audit } from './merchant-audit.js';

const merchantRoot = '/v1/merchant/draft-reviews';
const ownRoot = '/v1/studio/pinduoduo-drafts/:id/reviews';
const participant = { enterprise: true, tags: ['Studio Products'] };
const manager = { enterprise: true, manager: true, tags: ['Merchant draft reviews'] };
const params = object({ id: uuid });
const revision = integer(1, 2147483647);
const status = choice('pending', 'approved', 'returned');
const reason = text(1000);
const stamp = { type: 'string', format: 'date-time' };
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const skuFields = {
  specification: text(200, 0), sku: text(100, 0),
  priceMinor: nullable(integer(0, 1000000000)), stock: nullable(integer(0, 1000000000)),
};
const snapshot = object({ title: text(200), category: text(200, 0), description: text(8000, 0),
  ...skuFields, variants: array(object(skuFields), 49) });
const review = object({ id: uuid, draftId: uuid, revision, status, snapshot,
  submittedBy: uuid, submitterName: text(100), submittedAt: stamp,
  reviewedBy: nullable(uuid), reviewerName: nullable(text(100)), reviewedAt: nullable(stamp), reason: nullable(reason) });
const listResponse = { 200: object({ items: array(review, 100) }) };
const reviewResponse = { 200: review };

const selectReview = `SELECT r.id, r.draft_id AS "draftId", r.revision, r.status, r.snapshot,
  r.submitted_by AS "submittedBy", submitter.display_name AS "submitterName", r.submitted_at AS "submittedAt",
  r.reviewed_by AS "reviewedBy", reviewer.display_name AS "reviewerName", r.reviewed_at AS "reviewedAt", r.reason
  FROM merchant_draft_reviews r JOIN accounts submitter ON submitter.id=r.submitted_by
  LEFT JOIN accounts reviewer ON reviewer.id=r.reviewed_by`;

function draftKey(request) {
  return [request.context.workspaceId, request.context.accountId, request.params.id];
}

function draftSnapshot({ title, category, description, specification, sku, priceMinor, stock, variants }) {
  return { title, category, description, specification, sku, priceMinor, stock,
    variants: variants.map(({ specification, sku, priceMinor, stock }) => ({ specification, sku, priceMinor, stock })) };
}

async function getReview(db, [workspaceId, id], lock = false) {
  const found = await row(db, `${selectReview} WHERE r.workspace_id=$1 AND r.id=$2${lock ? ' FOR UPDATE OF r' : ''}`,
    [workspaceId, id]);
  if (!found) throw notFound('Draft review');
  return found;
}

async function submit(db, request) {
  const key = draftKey(request);
  const expected = request.body.revision;
  return db.transaction(async tx => {
    const draft = await lockDraft(tx, key);
    const previous = await row(tx, `${selectReview} WHERE r.workspace_id=$1 AND r.submitted_by=$2 AND r.draft_id=$3 AND r.revision=$4`,
      [...key, expected]);
    if (previous) return previous;
    if (draft.revision !== expected) throw new ApiError(409, 'DRAFT_CHANGED', 'Reload the draft before submitting it for review');
    const id = randomUUID();
    await tx.query(`INSERT INTO merchant_draft_reviews (workspace_id,submitted_by,draft_id,revision,id,snapshot)
      VALUES ($1,$2,$3,$4,$5,$6)`, [...key, expected, id, draftSnapshot(draft)]);
    await audit(tx, request, 'workspace', 'draft-review.submitted', id, { draftId: draft.id, revision: expected });
    return getReview(tx, [key[0], id]);
  });
}

async function decide(db, request) {
  const { workspaceId, accountId } = request.context;
  const id = request.params.id;
  const status = request.body.status;
  const reason = request.body.reason?.trim() || null;
  if (status === 'returned' && !reason) throw invalid('请填写退回理由');
  return db.transaction(async tx => {
    const current = await getReview(tx, [workspaceId, id], true);
    if (current.status !== 'pending') {
      if (current.status === status && current.reason === reason && current.reviewedBy === accountId) return current;
      throw new ApiError(409, 'DRAFT_REVIEW_DECIDED', '该版本已有审核结论，请刷新列表');
    }
    await tx.query(`UPDATE merchant_draft_reviews SET status=$3, reason=$4, reviewed_by=$5, reviewed_at=now()
      WHERE workspace_id=$1 AND id=$2`, [workspaceId, id, status, reason, accountId]);
    await audit(tx, request, 'workspace', 'draft-review.' + status, id, { draftId: current.draftId, revision: current.revision });
    return getReview(tx, [workspaceId, id]);
  });
}

export function registerMerchantDraftReview(app, db) {
  route(app, 'GET', ownRoot, { ...participant, params, querystring: page, response: listResponse,
    summary: 'Read review history for an owned Pinduoduo listing draft' }, async request => {
    const key = draftKey(request);
    if (!await row(db, 'SELECT 1 FROM listing_drafts WHERE workspace_id=$1 AND account_id=$2 AND id=$3', key)) throw notFound('Draft');
    return { items: await rows(db, `${selectReview} WHERE r.workspace_id=$1 AND r.submitted_by=$2 AND r.draft_id=$3
      ORDER BY r.revision DESC LIMIT $4 OFFSET $5`, [...key, ...paginate(request.query)]) };
  });
  route(app, 'POST', ownRoot, { ...participant, params, body: object({ revision }), response: reviewResponse,
    summary: 'Submit an owned saved revision for enterprise review' }, request => submit(db, request));
  route(app, 'GET', merchantRoot, { ...manager, querystring: object({ ...page.properties, status }, []), response: listResponse,
    summary: 'List deliberately submitted Pinduoduo listing snapshots' }, async request => ({
    items: await rows(db, `${selectReview} WHERE r.workspace_id=$1 AND ($2::text IS NULL OR r.status=$2)
      ORDER BY r.submitted_at DESC,r.id DESC LIMIT $3 OFFSET $4`,
    [request.context.workspaceId, request.query.status ?? null, ...paginate(request.query)]),
  }));
  route(app, 'GET', merchantRoot + '/:id', { ...manager, params, response: reviewResponse,
    summary: 'Read a submitted listing snapshot' }, request => getReview(db, [request.context.workspaceId, request.params.id]));
  route(app, 'PATCH', merchantRoot + '/:id', { ...manager, params, response: reviewResponse,
    body: object({ status: choice('approved', 'returned'), reason }, ['status']),
    summary: 'Record the final decision on a submitted listing revision' }, request => decide(db, request));
}
