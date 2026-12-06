import { row, rows } from './db.js';
import { array, bool, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { activitySchema, readWorkspaceActivity } from './merchant-activity.js';

const customer = '/v1/platform/customers/:workspaceId';
const options = { tenant: false, tags: ['Platform operations'], params: object({ workspaceId: uuid }) };
const timestamp = { type: 'string', format: 'date-time' };
const credits = integer(0, 2147483647);
const ledgerEntry = object({
  id: { type: 'string', pattern: '^[0-9]+$' }, accountId: uuid,
  operation: choice('credit', 'transfer_in', 'transfer_out', 'reserve', 'settle', 'release'),
  amount: credits, balance: credits, reference: { type: 'string' }, createdAt: timestamp,
});
const auditEntry = object({
  id: uuid, action: text(64), actorId: uuid, actorName: text(100), targetId: text(128), occurredAt: timestamp,
  scope: choice('identity', 'workspace'), reason: { type: ['string', 'null'] }, requestId: text(128),
  enabled: {type:['boolean','null']}, revision: {...credits,type:['integer','null']},
});
const pagedResponse = entry => ({ 200: object({ items: array(entry, 100), hasMore: bool }) });

// Rewind the current wallet balance to each selected entry. Reservations affect the available balance only.
const ledgerQuery = `WITH selected AS (
  SELECT id,account_id,operation,amount,reference,created_at
  FROM ledger WHERE workspace_id=$1 ORDER BY id DESC LIMIT $2 OFFSET $3
)
SELECT entry.id::text,entry.account_id AS "accountId",entry.operation,entry.amount,entry.reference,entry.created_at AS "createdAt",
  (wallet.balance-later.delta)::integer AS balance
FROM selected entry JOIN wallets wallet ON wallet.workspace_id=$1 AND wallet.account_id=entry.account_id
CROSS JOIN LATERAL (
  SELECT COALESCE(sum(CASE operation WHEN 'credit' THEN amount WHEN 'transfer_in' THEN amount ELSE -amount END),0) AS delta
  FROM ledger WHERE workspace_id=$1 AND account_id=entry.account_id AND id>entry.id
    AND operation IN ('credit','transfer_in','transfer_out','settle')
) later ORDER BY entry.id DESC`;

const auditQuery = `SELECT id,action,actor_id AS "actorId",target_id AS "targetId",occurred_at AS "occurredAt",scope,
  request_id AS "requestId",
  CASE WHEN action LIKE 'platform.%' AND jsonb_typeof(detail->'reason')='string' THEN detail->>'reason' END AS reason,
  CASE WHEN action='platform.feature-availability' THEN (detail->>'enabled')::boolean END AS enabled,
  CASE WHEN action='platform.feature-availability' THEN (detail->>'revision')::integer END AS revision
  FROM merchant_events WHERE workspace_id=$1 AND scope=$2
    AND ($3::timestamptz IS NULL OR (occurred_at,id)<($3,$4::uuid))
  ORDER BY occurred_at DESC,id DESC LIMIT $5`;

async function readAudit(control, db, workspaceId, { limit = 30, beforeAt, beforeId }) {
  if (Boolean(beforeAt) !== Boolean(beforeId)) throw invalid('Specify both cursor fields');
  const read = (source, scope) => rows(source, auditQuery, [workspaceId, scope, beforeAt ?? null, beforeId ?? null, limit + 1]);
  const [identity, operations] = await Promise.all([read(control, 'identity'), read(db, 'workspace')]);
  const items = [...identity, ...operations].sort((a, b) =>
    new Date(b.occurredAt) - new Date(a.occurredAt) || b.id.localeCompare(a.id));
  const selected = items.slice(0, limit);
  const actors = selected.length ? await rows(control, 'SELECT id,display_name AS name FROM accounts WHERE id=ANY($1::uuid[])',
    [selected.map(item => item.actorId)]) : [];
  const names = new Map(actors.map(actor => [actor.id, actor.name]));
  return { items: selected.map(item => ({ ...item, actorName: names.get(item.actorId) ?? item.actorId })), hasMore: items.length > limit };
}

export function registerPlatformActivity(app, { control, router, requireOperator }) {
  const readCustomer = handler => async request => {
    requireOperator(request);
    const workspaceId = request.params.workspaceId.toLowerCase();
    if (!await row(control, 'SELECT 1 FROM workspaces WHERE id=$1', [workspaceId])) throw notFound('Workspace');
    return handler(await router.forWorkspace(workspaceId), workspaceId, request.query);
  };

  route(app, 'GET', customer + '/activity', {
    ...options, ...activitySchema, summary: 'Read customer task and realtime session usage',
  }, readCustomer(readWorkspaceActivity));

  route(app, 'GET', customer + '/ledger', {
    ...options, querystring: page, response: pagedResponse(ledgerEntry), summary: 'Read customer wallet entries',
  }, readCustomer(async (db, workspaceId, query) => {
    const [limit, offset] = paginate(query);
    const items = await rows(db, ledgerQuery, [workspaceId, limit + 1, offset]);
    return { items: items.slice(0, limit), hasMore: items.length > limit };
  }));

  route(app, 'GET', customer + '/audit', {
    ...options, querystring: object({ limit: page.properties.limit, beforeAt: timestamp, beforeId: uuid }, []),
    response: pagedResponse(auditEntry), summary: 'Read customer administration history',
  }, readCustomer((db, workspaceId, query) => readAudit(control, db, workspaceId, query)));
}
