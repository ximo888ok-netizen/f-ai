import { catalog } from './catalog.js';
import { rows } from './db.js';
import { array, choice, object, page, paginate, route, text, uuid } from './http.js';

const state = choice('pending', 'submitted', 'failed', 'cancelled');
const timestamp = { type: 'string', format: 'date-time' };
const publicErrors = [
  'INSUFFICIENT_CREDITS', 'CREDIT_LIMIT_EXCEEDED', 'CAPABILITY_UNAVAILABLE', 'MODEL_NOT_SUPPORTED',
  'MODEL_STREAM_UNAVAILABLE', 'MEMBER_SUSPENDED', 'MEMBERSHIP_REVOKED', 'PLUGIN_DISABLED', 'FEATURE_NOT_AVAILABLE',
  'PROJECT_ARCHIVED', 'CONNECTION_DISABLED', 'SHOP_AUTH_EXPIRED', 'SHOP_PERMISSION_DENIED',
  'CONSENT_REQUIRED', 'IMAGE_PREFLIGHT_FAILED', 'IMAGE_PREFLIGHT_REQUIRED',
];
const record = object({
  id: uuid, memberId: uuid, memberName: text(100), capabilityId: text(120), capabilityName: text(160),
  modelId: { ...text(64), type: ['string', 'null'] }, state, runAt: timestamp,
  taskId: { ...uuid, type: ['string', 'null'] }, errorCode: { type: ['string', 'null'] },
  createdAt: timestamp, updatedAt: timestamp,
});

// Schedules keep the owner's full submission. Only capability and model identifiers are projected.
const scheduleQuery = `
  SELECT s.id, s.account_id AS "memberId", a.display_name AS "memberName", s.request->>'capabilityId' AS "capabilityId",
    CASE WHEN t.provider_id LIKE 'model:%' THEN substr(t.provider_id,7) ELSE s.request->>'modelId' END AS "modelId",
    s.state, s.run_at AS "runAt", t.id AS "taskId",
    CASE WHEN s.error_code=ANY($6::text[]) THEN s.error_code WHEN s.state='failed' THEN 'SCHEDULE_DISPATCH_ERROR' END AS "errorCode",
    s.created_at AS "createdAt", s.updated_at AS "updatedAt"
  FROM schedules s JOIN accounts a ON a.id=s.account_id
  LEFT JOIN tasks t ON t.id=s.task_id AND t.workspace_id=s.workspace_id AND t.account_id=s.account_id
  WHERE s.workspace_id=$1
    AND ($2::text IS NULL OR strpos(lower(a.display_name),lower($2))>0 OR s.account_id::text=lower($2))
    AND ($3::text IS NULL OR s.state=$3)
  ORDER BY s.created_at DESC,s.id DESC LIMIT $4 OFFSET $5`;

export function registerMerchantSchedules(app, db) {
  route(app, 'GET', '/v1/merchant/schedules', {
    manager: true, enterprise: true, tags: ['Merchant'], summary: 'List enterprise schedules and their dispatch status',
    querystring: object({ ...page.properties, member: text(100), state }, []),
    response: { 200: object({ items: array(record, 100) }) },
  }, async request => {
    const { member, state } = request.query;
    const items = await rows(db, scheduleQuery, [
      request.context.workspaceId, member?.trim() || null, state ?? null, ...paginate(request.query), publicErrors,
    ]);
    return { items: items.map(item => ({ ...item, capabilityName: catalog.get(item.capabilityId)?.name ?? item.capabilityId })) };
  });
}
