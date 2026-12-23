import { randomUUID } from 'node:crypto';
import { GeneratedFile } from './model-file.js';
import { MediaOutputs, storeMediaOutputs } from './media-skill-files.js';
import { PendingModelJob } from './model-http.js';
import { taskAssets } from './assets.js';
import { checkImageInputs, needsImageReview } from './image-preflight.js';
import { catalog } from './catalog.js';
import { row, rows } from './db.js';
import { ApiError } from './http.js';
import { gatewayMediaKind, matchingProviders, ProviderError, taskProvider } from './providers.js';
import { lockModelAliases } from './merchant-model-locks.js';
import { acceptedProvider, checkProvider, sealJobRevision, unavailableJobRevision } from './worker-model-job.js';
import { dispatchSchedule } from './schedules.js';
import { capabilitySignature, finishTask, legacyChatCapabilitySignature, shopFingerprint } from './tasks.js';
import { matchesTaskContract } from './video-options.js';
import { modelProviders, requireConnection, shopGrantExpired } from './merchant-connections.js';
import { requireFeature } from './merchant-features.js';
import { accessibleProject } from './merchant-projects.js';
import { logTask } from './task-events.js';
import { dispatchFeishuReply } from './feishu-channel.js';
import { processKnowledgeIngest } from './knowledge-ingest.js';
import { pollKnowledgeSource } from './knowledge-sources.js';
import { dispatchSms } from './sms-channel.js';
import { maintainRealtimeVoice } from './realtime-voice.js';
import { appendTaskText } from './task-stream.js';
import { decodeImage } from './raster.js';
import { resolveChatImages } from './chat-images.js';
import { chatImages, verifyChatCapabilities } from './model-chat.js';

// Both older chat schemas are subsets of the current input contract.
const compatibleChatContracts = new Set([
  legacyChatCapabilitySignature,
  '586bbe662b459870cb074e7b411a90d0f2ee9cdcfeabd4a2efb4c0127a4c0ddb', // Agent handoff 87f0f24
]);
const maxAttempts = 3;

// Only explicit refusals may move a paid creation request to another package.
// A timeout, corrupt response or missing acknowledgement might already be billable.
function packageRejected(error) {
  return error?.code==='PROVIDER_REJECTED' && [400,401,403,404,405,415,422,429].includes(error.status);
}

function nextPackageFailover(provider, current) {
  if (!Array.isArray(provider?.packageRoutes) || provider.packageRoutes.length < 2) return null;
  const tried = new Set([
    ...(Array.isArray(current.input?.triedPackages) ? current.input.triedPackages : []),
    provider.activePackageId,
  ].filter(Boolean));
  const nextRoute = provider.packageRoutes.find(r => !tried.has(r.packageId));
  return nextRoute ? { nextRoute, tried: [...tried] } : null;
}

// Keep control-plane locks until the tenant transaction commits. Only wrap
// short DB operations. Network and encoding work happen outside both locks.
export function workerTransaction(db, identityDb, operation) {
  return identityDb.transaction(identity => db === identityDb
    ? operation(identity, identity) : db.transaction(tx => operation(tx, identity)));
}

export async function workerOwnsWorkspace(tx, identity, workspaceId) {
  // A missing route cannot be row locked. Cutover locks the workspace FOR
  // UPDATE before creating its preparing marker, so check again under SHARE.
  if (!await row(identity, 'SELECT id FROM workspaces WHERE id=$1 FOR SHARE', [workspaceId])) return false;
  const route = await row(identity,
    'SELECT state,binding_id FROM workspace_database_routes WHERE workspace_id=$1 FOR SHARE', [workspaceId]);
  if (tx === identity) return !route && !await row(tx, 'SELECT 1 FROM dedicated_database_identity WHERE singleton=true');
  if (route?.state !== 'active') return false;
  return Boolean(await row(tx, `SELECT 1 FROM dedicated_database_identity
    WHERE singleton=true AND workspace_id=$1 AND binding_id=$2 FOR SHARE`, [workspaceId, route.binding_id]));
}

async function claim(db, identityDb, providers, shortTasksOnly) {
  return workerTransaction(db, identityDb, async (connection, identity) => {
    const task = await row(connection, [
      'SELECT * FROM tasks',
      "WHERE ((state = 'queued' AND available_at <= now()) OR (state = 'running' AND lease_until <= now()))",
      'AND NOT EXISTS (SELECT 1 FROM workspace_database_routes r WHERE r.workspace_id = tasks.workspace_id)',
      "AND (NOT $1::boolean OR plugin_id NOT IN ('image', 'video'))",
      'ORDER BY available_at, created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED',
    ].join(' '), [shortTasksOnly]);
    if (!task || !await workerOwnsWorkspace(connection, identity, task.workspace_id)) return null;
    if (task.provider_sent_at && !task.provider_job_id && task.state === 'running') {
      await finishTask(connection, task, 'failed', null, 'PROVIDER_OUTCOME_UNKNOWN');
      return { expired: true };
    }
    if (task.provider_job_id && Date.now() - new Date(task.provider_sent_at).getTime() >= 24 * 3600 * 1000) {
      await finishTask(connection, task, 'failed', null, 'MODEL_JOB_EXPIRED');
      return { expired: true };
    }
    if (!task.provider_job_id && task.attempts >= maxAttempts) {
      await finishTask(connection, task, 'failed', null, 'WORKER_LEASE_EXPIRED');
      return { expired: true };
    }
    const lease = randomUUID();
    const timeout = task.input.providerRunTimeoutMs ?? providers.get(task.provider_id)?.runTimeoutMs ?? 0;
    const leaseSeconds = Math.max(120, Math.ceil(timeout / 1000) + 15);
    const claimed = await row(connection, [
      "UPDATE tasks SET state = 'running', attempts = attempts + CASE WHEN provider_job_id IS NULL THEN 1 ELSE 0 END, updated_at = now(),",
      "lease_id = $2, lease_until = now() + $3::integer * interval '1 second' WHERE id = $1 RETURNING *",
    ].join(' '), [task.id, lease, leaseSeconds]);
    if (!claimed.provider_job_id) await logTask(connection, claimed.id, 'running', claimed.attempts);
    return claimed;
  });
}

// Preserve an already accepted, self-contained local text check. It cannot
// access a shop, call a model or fetch assets. All external dispatch requires
// currently active membership even if the task was queued before suspension.
function mayCompleteAcceptedTask(member,task) {
  return member?.state==='active' || (member?.state==='suspended' && task.provider_id==='local' &&
    task.capability_id==='copywriting.detect-terms' && !task.project_id);
}

async function providerPayload(db, identityDb, task, capability, shops) {
  const scope = await row(identityDb, 'SELECT m.role, m.state, w.kind FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = $1 AND m.account_id = $2', [task.workspace_id, task.account_id]);
  if (!mayCompleteAcceptedTask(scope,task)) throw new ProviderError('MEMBERSHIP_REVOKED');
  const context = { ...scope, workspaceId: task.workspace_id, accountId: task.account_id };
  if (capability.mediaSkill) await requireFeature(db, context, capability.pluginId, capability.id);
  await accessibleProject(db, context, task.project_id, true);
  if (!task.feature_version) {
    const setting = await row(db, 'SELECT enabled FROM plugin_settings WHERE workspace_id=$1 AND plugin_id=$2', [task.workspace_id, task.plugin_id]);
    if (setting?.enabled === false) throw new ProviderError('PLUGIN_DISABLED');
  }
  if (task.provider_id === 'local') return null;

  const { mode, parameters } = task.input;
  const { assetIds, shopId, listing, guidanceIds, ...providerParameters } = parameters;
  if (task.input.guidedMessages) providerParameters.messages = task.input.guidedMessages;
  if (capability.id === 'model.chat' && chatImages(providerParameters.messages).length) {
    if (scope.state !== 'active') throw new ProviderError('MEMBERSHIP_REVOKED');
    providerParameters.messages = await resolveChatImages(db, context, providerParameters.messages, capability);
  }

  let shopReference;
  if (shopId) {
    const shop = shops.get(shopId);
    if (scope.state!=='active' || !shop || shop.workspaceId !== task.workspace_id || shop.platform !== parameters.platform || context.role === 'member' || !shop.capabilities.includes(capability.id)) {
      throw new ProviderError('SHOP_PERMISSION_DENIED');
    }
    if (shopGrantExpired(shop)) throw new ProviderError('SHOP_AUTH_EXPIRED');
    await requireConnection(db, task.workspace_id, 'shop', shop.id);
    if (task.input.shopFingerprint !== shopFingerprint(shop)) throw new ProviderError('SHOP_BINDING_CHANGED');
    shopReference = shop.gatewayReference;
  }
  const ids = await taskAssets(db, context, assetIds ?? listing?.assetIds ?? [], capability);
  const assets = ids.length ? await rows(db, 'SELECT id, media_type, data, consent_expires_at, image_source_review FROM assets WHERE workspace_id = $1 AND account_id = $2 AND id = ANY($3::uuid[]) AND NOT rights_restricted', [task.workspace_id, task.account_id, ids]) : [];
  const assetsById = new Map(assets.map(asset => [asset.id, asset]));
  if (assets.length !== ids.length) throw new ProviderError('ASSET_REMOVED');
  const orderedAssets=ids.map(id=>assetsById.get(id));
  if (needsImageReview(capability)) checkImageInputs(capability,orderedAssets);
  if (capability.requiresConsent && assets.some(asset => new Date(asset.consent_expires_at).getTime() <= Date.now())) {
    throw new ProviderError('CONSENT_REQUIRED');
  }
  if (listing) {
    const { assetIds: listingAssets, ...fields } = listing;
    providerParameters.listing = fields;
  }
  return {
    capabilityId: capability.id, mode, parameters: providerParameters,
    ...(task.input.imageQuality ? { imageQuality: task.input.imageQuality } : {}),
    ...(shopReference ? { shopReference } : {}),
    assets: orderedAssets.map(asset=>({mediaType:asset.media_type,dataBase64:Buffer.from(asset.data).toString('base64')})),
  };
}

async function authorizeDispatch({ db, identityDb, providers }, task, capability) {
  // Serialize against membership changes until the authorized lease write commits.
  // The provider call runs after this transaction and any routed transaction end.
  return identityDb.transaction(async identity => {
    const member = await row(identity, 'SELECT role, state FROM memberships WHERE workspace_id=$1 AND account_id=$2 FOR SHARE',
      [task.workspace_id, task.account_id]);
    if (!mayCompleteAcceptedTask(member,task)) throw new ProviderError('MEMBERSHIP_REVOKED');
    if (capability.pluginId === 'operations' && member.role === 'member') throw new ProviderError('SHOP_PERMISSION_DENIED');
    const grant = await row(identity,'SELECT unlocked FROM account_plugin_entitlements WHERE account_id=$1 AND plugin_id=$2 FOR SHARE',
      [task.account_id,task.plugin_id]);
    if (grant?.unlocked===false) throw new ProviderError('FEATURE_REVOKED');
    const alias = task.provider_id.startsWith('model:') ? task.provider_id.slice(6) : null;
    if (alias) await identity.query('SELECT id FROM cloud_model_registry WHERE id=$1 FOR SHARE', [alias]);
    const mark = async tx => {
      if (!await workerOwnsWorkspace(tx, identity, task.workspace_id)) return null;
      if (alias) await lockModelAliases(tx, task.workspace_id, [alias], true);
      const available = await modelProviders(tx, task.workspace_id, providers, {
        accountId:task.account_id, capability, identity, lockPolicy:true,
      });
      const baseProvider = taskProvider(available, task.provider_id);
      const triedPkgs = new Set(Array.isArray(task.input?.triedPackages) ? task.input.triedPackages : []);
      const activeRoute = Array.isArray(baseProvider?.packageRoutes)
        ? baseProvider.packageRoutes.find(r => !triedPkgs.has(r.packageId))
        : null;
      const provider = activeRoute
        ? Object.assign(Object.create(activeRoute.adapter), {
          activePackageId: activeRoute.packageId,
          packageRoutes: baseProvider.packageRoutes,
        })
        : baseProvider;
      checkProvider(provider, task, capability);
      if (capability.id === 'model.chat') verifyChatCapabilities(provider.info, task.input.parameters);
      const lease = "WHERE id=$1 AND lease_id=$2 AND state='running'";
      const key = [task.id, task.lease_id];
      const marked = provider.signature || provider.nonRepeatable
        ? await row(tx, 'UPDATE tasks SET provider_sent_at=now(),provider_poll_snapshot=$3 ' + lease + ' RETURNING id',
          [...key, sealJobRevision(providers, task, activeRoute?.adapter ?? provider)])
        : await row(tx, 'SELECT id FROM tasks ' + lease + ' FOR UPDATE', key);
      return marked ? provider : null;
    };
    return identityDb === db ? mark(identity) : db.transaction(mark);
  });
}

export async function workOnce({ db, providers, shops, videoArchive, identityDb = db, shortTasksOnly = false, logger }) {
  const task = await claim(db, identityDb, providers, shortTasksOnly);
  if (!task) return false;
  if (task.expired) return true;
  const capability = catalog.get(task.capability_id);
  // A provider job already accepted upstream can still be polled to settle its result.
  let provider;
  let result;
  let failure;
  try {
    if (!capability) throw new ProviderError('CAPABILITY_UNAVAILABLE');
    const savedContract = task.input.capabilitySignature;
    const legacyChat = capability.id === 'model.chat' && compatibleChatContracts.has(savedContract);
    if (savedContract && !legacyChat && !matchesTaskContract(capability.id, savedContract, capabilitySignature(capability))) {
      throw new ProviderError('CAPABILITY_CONFIGURATION_CHANGED');
    }
    if (task.provider_job_id) {
      provider = await acceptedProvider(db, providers, task, capability);
      result = await provider.poll(task.provider_job_id);
    } else {
      const payload = await providerPayload(db, identityDb, task, capability, shops);
      provider = await authorizeDispatch({ db, identityDb, providers }, task, capability);
      if (!provider) return true;
      if (task.capability_id==='model.chat' && task.input.parameters.stream===true) {
        if (!provider.streamText) throw new ProviderError('MODEL_STREAM_UNAVAILABLE');
        result=await provider.streamText(payload,(sequence,text,kind)=>appendTaskText(db,task,sequence,text,kind));
      } else result=await provider.run(task,payload);
      if (gatewayMediaKind(capability.id)==='video' && (provider.signature || provider.nonRepeatable) &&
          !(result instanceof PendingModelJob ? String(result.id ?? '').trim() : result instanceof GeneratedFile ||
            [result?.assetId,result?.url].some(value=>typeof value==='string' && value.trim()))) {
        throw new ProviderError('INVALID_PROVIDER_RESULT');
      }
    }
    if (task.provider_id === 'gateway' && result?.assetId && gatewayMediaKind(task.capability_id)) {
      const asset = await row(db, 'SELECT media_type FROM assets WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND NOT rights_restricted',
        [task.workspace_id, task.account_id, result.assetId]);
      if (!asset || !(capability.pluginId === 'image' ? ['image/png','image/jpeg'] : ['video/mp4']).includes(asset.media_type)) {
        throw new ProviderError('INVALID_PROVIDER_RESULT');
      }
      result = { ...result, type:capability.pluginId, mediaType:asset.media_type };
    }
    if (task.input.requireImageAsset && !(result instanceof PendingModelJob)) {
      if (!(result instanceof GeneratedFile)) result = GeneratedFile.image(result?.dataBase64, result?.mediaType);
      if (!['image/png','image/jpeg'].includes(result.mediaType)) throw new ProviderError('INVALID_PROVIDER_IMAGE');
    }
    if (result instanceof GeneratedFile && (task.input.requireImageAsset || (task.provider_id === 'gateway' && task.capability_id === 'image.main-image'))) {
      try {
        await decodeImage(result.bytes);
      } catch {
        throw new ProviderError('INVALID_PROVIDER_IMAGE');
      }
    }
  } catch (error) {
    result = undefined;
    if (error instanceof ApiError) failure = new ProviderError(error.code);
    else if (error instanceof ProviderError) {
      const cannotPoll = task.provider_job_id && error.code === 'PROVIDER_REJECTED' && [401, 403, 404].includes(error.status);
      failure = cannotPoll ? unavailableJobRevision() : error;
    } else failure = new ProviderError('TASK_EXECUTION_ERROR', (!provider?.signature && !provider?.nonRepeatable) || Boolean(task.provider_job_id));
    if (!task.provider_job_id && capability?.pluginId==='video' && (provider?.signature || provider?.nonRepeatable) &&
        !packageRejected(failure) &&
        (failure.retryable || ['INVALID_PROVIDER_RESULT','PROVIDER_RESPONSE_TOO_LARGE','TASK_EXECUTION_ERROR',
          'PROVIDER_UNREACHABLE','PROVIDER_REJECTED'].includes(failure.code))) {
      // Lost or malformed creation receipts must also block manual regeneration.
      failure = new ProviderError('PROVIDER_OUTCOME_UNKNOWN');
    }
  }
  if (failure) logger?.warn?.({taskId: task.id, errorCode: failure.code}, 'Task execution failed');
  const archive = videoArchive && capability?.pluginId === 'video' && result?.type === 'video' && typeof result.url === 'string'
    ? await videoArchive(result.url) : null;
  if (archive) result = { ...result, archiveStatus: archive.status };

  await workerTransaction(db, identityDb, async (connection, identity) => {
    if (!await workerOwnsWorkspace(connection, identity, task.workspace_id)) return;
    const current = await row(connection, "SELECT * FROM tasks WHERE id = $1 AND lease_id = $2 AND state = 'running' FOR UPDATE", [task.id, task.lease_id]);
    if (!current) return;
    const waitingForRevision = current.provider_job_id && failure?.code === 'MODEL_JOB_CONFIGURATION_UNAVAILABLE';
    if (result instanceof PendingModelJob || waitingForRevision || (current.provider_job_id && failure?.retryable && current.poll_failures < maxAttempts - 1)) {
      const jobId = current.provider_job_id ?? result.id;
      await connection.query([
        "UPDATE tasks SET provider_job_id = $2, lease_until = now() + interval '15 seconds', lease_id = NULL,",
        'poll_failures = $3, error_code = $4, updated_at = now() WHERE id = $1',
      ].join(' '), [current.id, jobId, failure ? current.poll_failures + Number(!waitingForRevision) : 0, failure?.code ?? null]);
      if (!current.provider_job_id) await logTask(connection, current.id, 'provider_pending', current.attempts);
      else if (failure && (!waitingForRevision || current.error_code !== failure.code)) await logTask(connection, current.id, 'retrying', current.attempts, failure.code);
    } else if (!current.provider_job_id && packageRejected(failure) &&
        (!failure.retryable || current.attempts >= maxAttempts) &&
        current.provider_id.startsWith('model:')) {
      const failover = nextPackageFailover(provider, current);
      if (failover) {
        if (current.input?.parameters?.stream === true) {
          await connection.query('DELETE FROM task_text_chunks WHERE task_id=$1', [current.id]);
        }
        const nextInput = {
          ...current.input,
          ...(failover.nextRoute.adapter.signature ? { modelSignature: failover.nextRoute.adapter.signature } : {}),
          ...(failover.nextRoute.adapter.runTimeoutMs ? { providerRunTimeoutMs: failover.nextRoute.adapter.runTimeoutMs } : {}),
          triedPackages: failover.tried,
        };
        await connection.query([
          "UPDATE tasks SET state = 'queued', input = $2, attempts = 0, lease_id = NULL, lease_until = NULL,",
          "provider_sent_at = NULL, provider_poll_snapshot = NULL, available_at = now(), error_code = $3, updated_at = now() WHERE id = $1",
        ].join(' '), [current.id, nextInput, 'FAILOVER_PKG:' + failure.code]);
        await logTask(connection, current.id, 'retrying', 0, 'FAILOVER_PKG:' + failover.nextRoute.packageId);
      } else {
        await finishTask(connection, current, 'failed', null, failure.code);
      }
    } else if (!current.provider_job_id && failure?.retryable && failure.code!=='PROVIDER_OUTCOME_UNKNOWN' && current.attempts < maxAttempts) {
      await connection.query([
        "UPDATE tasks SET state = 'queued', lease_id = NULL, lease_until = NULL, provider_sent_at = NULL,",
        "available_at = now() + $2::integer * interval '1 second', provider_poll_snapshot = NULL, error_code = $3, updated_at = now() WHERE id = $1",
      ].join(' '), [current.id, 2 ** current.attempts, failure.code]);
      await logTask(connection, current.id, 'retrying', current.attempts, failure.code);
    } else {
      if (result instanceof MediaOutputs) result=await storeMediaOutputs(connection,current,result);
      const file = archive?.file ?? (result instanceof GeneratedFile ? result : null);
      if (file) {
        const assetId = randomUUID();
        const extension = { 'image/png': '.png', 'image/jpeg': '.jpg', 'audio/mpeg': '.mp3', 'video/mp4': '.mp4' }[file.mediaType];
        await connection.query([
          'INSERT INTO assets (id, workspace_id, account_id, name, media_type, source, purpose, data)',
          'VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        ].join(' '), [assetId, current.workspace_id, current.account_id, current.id + extension, file.mediaType, current.provider_id, current.capability_id, file.bytes]);
        result = { ...(archive ? result : file.result), type: file.mediaType.split('/')[0], modelId: current.input.modelId,
          assetId, mediaType: file.mediaType };
      }
      await finishTask(connection, current, failure ? 'failed' : 'succeeded', result ?? null, failure?.code ?? null);
    }
  });
  return true;
}

function pollDatabase(dependencies,logger,processDatabase,interval) {
  let stopping = false;
  let timer;
  let pending;
  const run = () => {
    if (stopping) return;
    pending = Promise.resolve()
      .then(() => dependencies.resolveDatabase ? dependencies.resolveDatabase() : dependencies.db)
      .then(db => db && processDatabase(db))
      .catch(error => logger.error({errorCode: error?.code}, 'Background work could not be processed'))
      .finally(() => {
        if (!stopping) timer = setTimeout(run, interval);
      });
  };
  run();
  return async () => {
    stopping = true;
    clearTimeout(timer);
    await pending;
  };
}

export function startWorker(dependencies, logger) {
  const stopTasks = pollDatabase(dependencies,logger,async db => {
    const scoped = { ...dependencies, db, logger };
    if (scoped.tasksOnly) return workOnce(scoped);
    const schedule = dispatchSchedule(scoped);
    const tasks = scoped.maintenanceOnly ? schedule : schedule.then(() => workOnce(scoped));
    const results = await Promise.allSettled(scoped.feishu ? [tasks,dispatchFeishuReply(scoped)] : [tasks]);
    for (const result of results) {
      if (result.status === 'rejected') logger.error({errorCode: result.reason?.code}, 'Background work could not be processed');
    }
  },500);
  // Expiring a call must not wait for an unrelated long-running model task.
  const stopVoice = !dependencies.tasksOnly && dependencies.realtimeVoice
    ? pollDatabase(dependencies, logger, db => maintainRealtimeVoice(db, dependencies.realtimeVoice), 1000)
    : undefined;
  const stopSms = !dependencies.tasksOnly && dependencies.sms
    ? pollDatabase(dependencies, logger, db => dispatchSms({...dependencies,db}), 1000)
    : undefined;
  const stopTraceRetention = !dependencies.tasksOnly
    ? pollDatabase(dependencies, logger, async db => {
        await db.query("DELETE FROM generation_knowledge_traces WHERE created_at < now() - interval '180 days'");
        await db.query("DELETE FROM knowledge_outcomes WHERE created_at < now() - interval '90 days'");
      }, 86400000)
    : undefined;
  const stopIngest = !dependencies.tasksOnly
    ? pollDatabase(dependencies, logger, db => processKnowledgeIngest(db, {
        shared: !dependencies.resolveDatabase, identityDb: dependencies.identityDb,
      }), 2000)
    : undefined;
  const stopSources = !dependencies.tasksOnly && (dependencies.feishu?.size || dependencies.cloudAssets?.size)
    ? pollDatabase(dependencies, logger, db => pollKnowledgeSource(db,dependencies), 15000)
    : undefined;
  return async () => { await Promise.all([stopTasks(),stopVoice?.(),stopSms?.(),stopTraceRetention?.(),stopIngest?.(),stopSources?.()]); };
}
