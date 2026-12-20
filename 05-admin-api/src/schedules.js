import { requireFeature } from './merchant-features.js';
import { modelProviders } from './merchant-connections.js';

import { randomUUID } from 'node:crypto';
import { digest } from './auth.js';
import { capabilityRules, catalog } from './catalog.js';
import { row, rows } from './db.js';
import { ApiError, array, choice, freeObject, integer, invalid, notFound, object, page, paginate, route, uuid } from './http.js';
import { modelIdSchema } from './models.js';
import { providerFor } from './providers.js';
import { keySchema, stableJson, submitInTransaction } from './tasks.js';
import { accessibleProject } from './merchant-projects.js';
import { taskAssets } from './assets.js';
import { needsImageReview } from './image-preflight.js';
import { checkTiming, nextOccurrence, timingFields } from './schedule-options.js';

const tags = ['Schedules'];
const schedulable = [...catalog.values()].filter(capability => !capability.requiresConfirmation && ['local', 'gateway'].includes(capability.execution));
const byId = new Map(schedulable.map(capability => [capability.id, capability]));
const scheduleFieldsSql = local => `CASE WHEN request->>'projectId' IS NOT NULL THEN 'project' ELSE '${local ? 'local' : 'cloud'}' END AS source, id, run_at AS "runAt", request, state, task_id AS "taskId", error_code AS "errorCode",
  created_at AS "createdAt", updated_at AS "updatedAt", title, recurrence, valid_until AS "validUntil", paused,
  last_task_id AS "lastTaskId", revision`;
const scheduleFields = { ...timingFields, capabilityId:choice(...byId.keys()), modelId:modelIdSchema,
  mode:choice('chat','workflow'), projectId:uuid, parameters:freeObject, idempotencyKey:keySchema };
const scheduleBody = required => ({
  ...object({...scheduleFields,revision:integer(1,2147483647)},required),
  allOf:capabilityRules.filter(rule=>byId.has(rule.if.properties.capabilityId.const)),
});
const argsFor = request => [request.context.workspaceId,request.context.accountId,request.params.id];
const scope = 'workspace_id=$1 AND account_id=$2 AND id=$3 AND deleted_at IS NULL';

function parsePayload(body) {
  const {runAt, title, recurrence, validUntil, paused, revision, idempotencyKey, ...input} = body;
  if (title !== undefined && !title.trim()) throw invalid('Schedule title must contain text');
  return {runAt:new Date(runAt),title:title?.trim(),recurrence,validUntil,paused:paused ?? false,idempotencyKey,input,revision};
}

async function validateRequest(tx, context, providers, input) {
  const capability = byId.get(input.capabilityId);
  await requireFeature(tx, context, capability.pluginId, capability.id, true);
  await accessibleProject(tx, context, input.projectId, true, true);
  if (needsImageReview(capability)) await taskAssets(tx,context,input.parameters.assetIds ?? [],capability);
  const available = await modelProviders(tx, context.workspaceId, providers, {accountId:context.accountId});
  const providerId = providerFor(available, capability, input.modelId,
    capability.id === 'model.chat' && input.parameters.stream === true);
  available.get(providerId).validate?.(capability,input.parameters);
}

async function editable(tx, request, fields) {
  const entry = await row(tx, 'SELECT '+fields+',cycle_anchor FROM schedules WHERE '+scope+' FOR UPDATE', argsFor(request));
  if (!entry) throw notFound('Schedule');
  if (entry.state !== 'pending') throw new ApiError(409,'SCHEDULE_RESOLVED','This schedule has already been resolved');
  if (request.body?.revision !== undefined && request.body.revision !== entry.revision) {
    throw new ApiError(409,'SCHEDULE_CHANGED','Schedule has changed. Reload before editing');
  }
  return entry;
}

export function registerSchedules(app, db, providers, local = false) {
  const fields = scheduleFieldsSql(local);
  route(app, 'POST', '/v1/schedules', {
    tags, summary: 'Schedule a task without reserving credits until dispatch',
    body:scheduleBody(['runAt','capabilityId','mode','parameters','idempotencyKey']),
  }, async (request, reply) => {
    const {runAt,title,recurrence,validUntil,paused,idempotencyKey,input} = parsePayload(request.body);
    const hash = digest(stableJson({runAt:runAt.toISOString(),input,...(title ? {title} : {}),
      ...(recurrence ? {recurrence} : {}),...(validUntil ? {validUntil} : {}),...(paused ? {paused} : {})}));
    const args = [request.context.workspaceId, request.context.accountId, idempotencyKey];
    const readExisting = async () => {
      const existing = await row(db, 'SELECT ' + fields + ', request_hash FROM schedules WHERE workspace_id = $1 AND account_id = $2 AND idempotency_key = $3', args);
      if (existing && existing.request_hash !== hash) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'The idempotency key belongs to a different schedule');
      return existing;
    };
    const existing = await readExisting();
    if (existing) return existing;
    checkTiming(runAt.toISOString(),validUntil,recurrence);
    const schedule = await db.transaction(async tx=>{
      await validateRequest(tx,request.context,providers,input);
      return row(tx, [
        'INSERT INTO schedules (id, workspace_id, account_id, idempotency_key, run_at, request, request_hash, state,title,recurrence,valid_until,paused,cycle_anchor)',
        "VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending',$8,$9,$10,$11,$5)",
        'ON CONFLICT (workspace_id, account_id, idempotency_key) DO NOTHING RETURNING ' + fields,
      ].join(' '), [randomUUID(), ...args, runAt, input, hash,title,recurrence,validUntil,paused]);
    });
    if (!schedule) return readExisting();
    reply.code(201);
    return schedule;
  });

  route(app, 'GET', '/v1/schedules', {
    tags, summary: 'List current member schedules and their linked task IDs', querystring: page,
  }, async request => ({
    items: await rows(db, 'SELECT ' + fields + ' FROM schedules WHERE workspace_id = $1 AND account_id = $2 AND deleted_at IS NULL ORDER BY created_at DESC, id LIMIT $3 OFFSET $4', [request.context.workspaceId, request.context.accountId, ...paginate(request.query)]),
  }));

  route(app,'GET','/v1/schedules/:id',{tags,params:object({id:uuid}),summary:'Read own schedule'},async request => {
    const entry = await row(db,'SELECT '+fields+' FROM schedules WHERE '+scope,argsFor(request));
    if (!entry) throw notFound('Schedule');
    return entry;
  });

  route(app,'PATCH','/v1/schedules/:id',{
    tags,params:object({id:uuid}),summary:'Update the configuration of a pending schedule',
    body:scheduleBody(['runAt','capabilityId','mode','parameters']),
  },request => db.transaction(async tx => {
    const previous=await editable(tx,request,fields);
    const {runAt,title,recurrence,validUntil,paused,input} = parsePayload(request.body);
    checkTiming(runAt.toISOString(),validUntil,recurrence);
    await validateRequest(tx,request.context,providers,input);
    return row(tx,`UPDATE schedules SET run_at=$4,request=$5,title=$6,recurrence=$7,valid_until=$8,paused=$9,
      cycle_anchor=$10,revision=revision+1,updated_at=now() WHERE ${scope} RETURNING ${fields}`,
      [...argsFor(request),runAt,input,title,recurrence,validUntil,paused,
        previous.recurrence?.kind===recurrence?.kind && previous.recurrence?.timezone===recurrence?.timezone &&
        new Date(previous.runAt).getTime()===runAt.getTime() ? previous.cycle_anchor ?? runAt : runAt]);
  }));

  route(app,'POST','/v1/schedules/:id/pause',{
    tags,params:object({id:uuid}),summary:'Pause a schedule or resume at its next occurrence',
    body:object({paused:{type:'boolean'},revision:integer(1,2147483647)}),
  },request=>db.transaction(async tx=>{
    const entry=await editable(tx,request,fields);
    const {paused}=request.body;
    if (paused===entry.paused) return entry;
    let runAt=entry.runAt;
    if (!paused && new Date(runAt).getTime()<=Date.now()) runAt=await nextOccurrence(tx,runAt,entry.recurrence,entry.cycle_anchor);
    if (!paused && (!runAt || entry.validUntil && new Date(runAt)>new Date(entry.validUntil))) {
      throw new ApiError(409,'SCHEDULE_EXPIRED','Choose a new schedule time before resuming');
    }
    return row(tx,`UPDATE schedules SET paused=$4,run_at=$5,revision=revision+1,updated_at=now()
      WHERE ${scope} RETURNING ${fields}`,[...argsFor(request),paused,runAt]);
  }));

  route(app,'POST','/v1/schedules/delete',{
    tags,summary:'Delete selected schedules and stop future dispatch',body:object({ids:{...array(uuid,100,1),uniqueItems:true}}),
  },request => db.transaction(async tx => {
    const ids=request.body.ids;
    const owned=await rows(tx,`SELECT id FROM schedules WHERE workspace_id=$1 AND account_id=$2
      AND id=ANY($3::uuid[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE`,[request.context.workspaceId,request.context.accountId,ids]);
    if (owned.length !== ids.length) throw notFound('Schedule');
    await tx.query(`UPDATE schedules SET deleted_at=now(),updated_at=now(),revision=revision+1,
      state=CASE WHEN state='pending' THEN 'cancelled' ELSE state END WHERE id=ANY($1::uuid[])`,[ids]);
    return {count:ids.length};
  }));

  route(app, 'POST', '/v1/schedules/:id/cancel', {
    tags, summary: 'Cancel a schedule before dispatch', params: object({ id: uuid }),
  }, async request => {
    const args = [request.context.workspaceId, request.context.accountId, request.params.id];
    return db.transaction(async connection => {
      const current = await row(connection, 'SELECT ' + fields + ' FROM schedules WHERE workspace_id = $1 AND account_id = $2 AND id = $3 AND deleted_at IS NULL FOR UPDATE', args);
      if (!current) throw notFound('Schedule');
      if (current.state === 'cancelled') return current;
      if (current.state !== 'pending') throw new ApiError(409, 'SCHEDULE_RESOLVED', 'This schedule has already been resolved');
      return row(connection, "UPDATE schedules SET state = 'cancelled', paused=false,revision=revision+1, updated_at = now() WHERE workspace_id = $1 AND account_id = $2 AND id = $3 RETURNING " + fields, args);
    });
  });
}

export async function dispatchSchedule({ db, providers, shops, identityDb = db }) {
  return db.transaction(async connection => {
    const pending = await row(connection, [
      'SELECT s.id, s.workspace_id, s.account_id,s.request,s.run_at,s.recurrence,s.valid_until,s.cycle_anchor, m.role, m.state AS member_state, w.kind',
      'FROM schedules s JOIN memberships m ON m.workspace_id = s.workspace_id AND m.account_id = s.account_id',
      'JOIN workspaces w ON w.id = s.workspace_id',
      "WHERE s.state = 'pending' AND NOT s.paused AND s.deleted_at IS NULL AND s.run_at <= now()",
      'AND NOT EXISTS (SELECT 1 FROM workspace_database_routes r WHERE r.workspace_id = s.workspace_id)',
      'ORDER BY s.run_at, s.id',
      'LIMIT 1 FOR UPDATE OF s SKIP LOCKED',
    ].join(' '));
    if (!pending) return false;

    await connection.query('SAVEPOINT submit_schedule');
    try {
      if (pending.valid_until && Date.parse(pending.valid_until) < Date.now()) {
        await connection.query("UPDATE schedules SET state='cancelled',revision=revision+1,updated_at=now() WHERE id=$1",[pending.id]);
        return true;
      }
      const {workspace_id:workspaceId,account_id:accountId}=pending;
      const membership = identityDb === db ? pending : await row(identityDb,
        'SELECT m.role,m.state AS member_state,w.kind FROM memberships m JOIN workspaces w ON w.id=m.workspace_id WHERE m.workspace_id=$1 AND m.account_id=$2',
        [workspaceId,accountId]);
      if (!membership) throw new ApiError(403,'MEMBERSHIP_REVOKED','Workspace membership no longer exists');
      if (membership.member_state !== 'active') throw new ApiError(403,'MEMBER_SUSPENDED','Workspace membership is suspended');
      const context = { workspaceId, accountId, role:membership.role, kind:membership.kind };
      const { task } = await submitInTransaction(connection, providers, shops, context, {
        ...pending.request, idempotencyKey: 'schedule:' + pending.id + (pending.recurrence ? ':' + new Date(pending.run_at).getTime() : ''),
      });
      const next = await nextOccurrence(connection,pending.run_at,pending.recurrence,pending.cycle_anchor);
      if (next && (!pending.valid_until || next <= new Date(pending.valid_until))) {
        await connection.query('UPDATE schedules SET run_at=$2,last_task_id=$3,revision=revision+1,updated_at=now() WHERE id=$1',
          [pending.id,next,task.id]);
      } else {
        await connection.query("UPDATE schedules SET state='submitted',task_id=$2,last_task_id=$2,revision=revision+1,updated_at=now() WHERE id=$1",
          [pending.id,task.id]);
      }
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      await connection.query('ROLLBACK TO SAVEPOINT submit_schedule');
      await connection.query("UPDATE schedules SET state = 'failed', error_code = $2, revision=revision+1, updated_at = now() WHERE id = $1", [pending.id, error.code]);
    }
    await connection.query('RELEASE SAVEPOINT submit_schedule');
    return true;
  });
}
