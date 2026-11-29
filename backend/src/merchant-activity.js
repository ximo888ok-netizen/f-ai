import { catalog, plugins } from './catalog.js';
import { row } from './db.js';
import { array, choice, integer, invalid, object, page, paginate, route, text, uuid } from './http.js';

const state = choice('queued', 'running', 'succeeded', 'failed', 'cancelled', 'opening', 'active', 'closing', 'closed');
const timestamp = { type: 'string', format: 'date-time' };
const tally = { type: 'string', pattern: '^[0-9]+$' };
const credits = integer(0, 2147483647);
const directory = [...plugins, { id: 'models', name: '模型工具' }];
const publicErrors = [
  'PROVIDER_REJECTED', 'PROVIDER_OUTCOME_UNKNOWN', 'PROVIDER_UNREACHABLE', 'INVALID_PROVIDER_RESULT',
  'CAPABILITY_UNAVAILABLE', 'CAPABILITY_CONFIGURATION_CHANGED', 'MODEL_CONFIGURATION_CHANGED',
  'MODEL_CONTENT_BLOCKED', 'MODEL_RESPONSE_INCOMPLETE', 'MODEL_JOB_EXPIRED', 'MODEL_STREAM_UNAVAILABLE',
  'CONNECTION_DISABLED', 'PLUGIN_DISABLED', 'FEATURE_NOT_AVAILABLE', 'MEMBERSHIP_REVOKED', 'WORKER_LEASE_EXPIRED',
  'SHOP_AUTH_EXPIRED', 'SHOP_PERMISSION_DENIED', 'SHOP_BINDING_CHANGED', 'ASSET_REMOVED', 'CONSENT_REQUIRED',
  'IMAGE_PREFLIGHT_FAILED', 'IMAGE_PREFLIGHT_REQUIRED', 'INVALID_PROVIDER_IMAGE', 'PROJECT_ARCHIVED',
  'VOICE_TURN_TIMEOUT', 'VOICE_TEXT_INVALID', 'VOICE_AUDIO_INVALID', 'VOICE_HANGUP_PENDING', 'VOICE_BINDING_CHANGED',
];
const record = object({
  id: uuid, memberId: uuid, memberName: text(100), pluginId: text(100), capabilityId: text(120), capabilityName: text(160),
  execution: choice('model', 'local', 'gateway', 'voice-turn', 'realtime', 'other'), modelIds: array(text(256), 3),
  state, errorCode: { type: ['string', 'null'] }, createdAt: timestamp, startedAt: { ...timestamp, type: ['string', 'null'] },
  updatedAt: { ...timestamp, type: ['string', 'null'] },
  reserved: credits, settled: credits, released: credits,
});

// Project only model aliases from validated multi-stage inputs. Offers, prompts, assets and outputs stay member-scoped.
const activityQuery = `WITH activity AS (
  SELECT t.id,t.account_id,t.id::text AS reference,t.plugin_id,t.capability_id,t.state,t.error_code,t.created_at,t.updated_at,
    CASE WHEN t.provider_id LIKE 'model:%' THEN 'model' WHEN t.provider_id IN ('local','gateway','voice-turn') THEN t.provider_id
      ELSE 'other' END AS execution,
    CASE WHEN t.provider_id LIKE 'model:%' THEN ARRAY[substr(t.provider_id,7)]
      WHEN t.provider_id='voice-turn' AND t.capability_id='model.voice-turn' THEN array_remove(ARRAY[
        t.input#>>'{parameters,transcriptionModelId}',t.input#>>'{parameters,chatModelId}',t.input#>>'{parameters,speechModelId}'
      ],NULL) ELSE ARRAY[]::text[] END AS models
  FROM tasks t WHERE t.workspace_id=$1 AND ($11::uuid IS NULL OR t.id=$11)
  UNION ALL
  SELECT v.id,v.account_id,'realtime:' || v.id,'models','voice.realtime',
    CASE WHEN (v.state='opening' AND v.close_requested) OR (v.state='active' AND v.expires_at<=now())
      THEN 'closing' ELSE v.state END,v.error_code,v.created_at,NULL,'realtime',ARRAY[v.model]
  FROM realtime_voice_sessions v WHERE v.workspace_id=$1 AND $11::uuid IS NULL
), billed AS (
  SELECT a.id,a.account_id AS "memberId",m.display_name AS "memberName",a.plugin_id AS "pluginId",a.capability_id AS "capabilityId",
    a.execution,a.models AS "modelIds",a.state,
    CASE WHEN a.error_code=ANY($10::text[]) THEN a.error_code WHEN a.error_code IS NOT NULL THEN 'TASK_EXECUTION_ERROR' END AS "errorCode",
    a.created_at AS "createdAt",a.updated_at AS "updatedAt",l.held-l.settled-l.released AS reserved,l.settled,l.released
  FROM activity a JOIN accounts m ON m.id=a.account_id
  CROSS JOIN LATERAL (
    SELECT COALESCE(max(amount) FILTER (WHERE operation='reserve'),0) AS held,
      COALESCE(max(amount) FILTER (WHERE operation='settle'),0) AS settled,
      COALESCE(max(amount) FILTER (WHERE operation='release'),0) AS released
    FROM ledger WHERE workspace_id=$1 AND account_id=a.account_id AND reference=a.reference AND operation IN ('reserve','settle','release')
  ) l WHERE ($2::text IS NULL OR strpos(lower(m.display_name),lower($2))>0) AND ($3::text IS NULL OR a.state=$3)
    AND ($4::text IS NULL OR a.plugin_id=$4) AND ($5::text IS NULL OR $5=ANY(a.models))
    AND ($6::timestamptz IS NULL OR a.created_at >= $6) AND ($7::timestamptz IS NULL OR a.created_at < $7)
), selected AS (
  SELECT * FROM billed ORDER BY "createdAt" DESC,id DESC,"memberId",execution LIMIT $8 OFFSET $9
), timed AS (
  SELECT s.*,CASE WHEN s.execution<>'realtime' THEN (SELECT min(e.created_at) FROM task_events e
    WHERE e.task_id=s.id AND e.event='running') END AS "startedAt" FROM selected s
)
SELECT jsonb_build_object('count',count(*)::text,'reserved',COALESCE(sum(reserved),0)::text,
  'settled',COALESCE(sum(settled),0)::text,'released',COALESCE(sum(released),0)::text) AS totals,
  (SELECT COALESCE(jsonb_agg(timed ORDER BY "createdAt" DESC,id DESC,"memberId",execution),'[]'::jsonb) FROM timed) AS items
FROM billed`;

export const activitySchema = {
  querystring: object({ ...page.properties, member: text(100), state, pluginId: text(100), modelId: text(256),
    from: timestamp, until: timestamp, taskId: uuid }, []),
  response: { 200: object({ items: array(record, 100), totals: object({ count: tally, reserved: tally, settled: tally, released: tally }),
    plugins: array(object({ id: text(100), name: text(100) }), 100) }) },
};

export async function readWorkspaceActivity(db, workspaceId, query) {
  const { member, state, pluginId, modelId, from, until, taskId } = query;
  if (from && until && Date.parse(from) >= Date.parse(until)) throw invalid('Choose an end date after the start date');
  const report = await row(db, activityQuery, [workspaceId, member?.trim() || null, state ?? null, pluginId ?? null,
    modelId ?? null, from ?? null, until ?? null, ...paginate(query), publicErrors, taskId ?? null]);
  return { ...report, plugins: directory, items: report.items.map(item => ({ ...item,
    capabilityName: item.execution === 'realtime' ? '实时语音' : catalog.get(item.capabilityId)?.name ?? item.capabilityId })) };
}

export function registerMerchantActivity(app, db) {
  route(app, 'GET', '/v1/merchant/activity', {
    ...activitySchema, manager: true, enterprise: true, tags: ['Merchant'],
    summary: 'List enterprise task and realtime session usage with credit ledger totals',
  }, request => readWorkspaceActivity(db, request.context.workspaceId, request.query));
}
