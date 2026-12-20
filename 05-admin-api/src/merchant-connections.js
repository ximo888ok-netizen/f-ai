import { row, rows } from './db.js';
import { ApiError, bool, choice, integer, notFound, object, route, text } from './http.js';
import { audit } from './merchant-audit.js';
import { withMerchantModels } from './merchant-models.js';
import { lockModelAliases } from './merchant-model-locks.js';
import { accountModelAllowlist, cloudModelProviders } from './cloud-model-providers.js';

const kinds = choice('model', 'shop', 'feishu', 'webdav');
const params = object({ kind: kinds, id: { ...text(100), pattern: '^[A-Za-z0-9_-]+$' } });
const options = { manager: true, enterprise: true, tags: ['Merchant connections'] };
const columns = 'kind,connector_id AS id,enabled,revision,check_state AS "checkState",checked_at AS "checkedAt"';
const canEnable = (check, state) => !check ||
  (state?.checkState === 'reachable' && Date.now() - new Date(state.checkedAt).getTime() < 15 * 60 * 1000);

export function shopGrantExpired(shop) {
  return shop.authorizedUntil != null && Date.parse(shop.authorizedUntil) <= Date.now();
}

function provisioned({ providers, shops, cloudAssets, feishu, integrations }, workspaceId) {
  const items = [];
  for (const provider of providers.values()) {
    if (provider.info && (!provider.availableIn || provider.availableIn(workspaceId))) {
      const { id, name, model, kind: modelKind, protocol, capabilities, videoOptions, source } = provider.info;
      items.push({ kind: 'model', id, name: name ?? id, model, modelKind, protocol, capabilities, videoOptions, source,
        check: typeof provider.check === 'function' ? provider.check.bind(provider) : undefined });
    }
  }
  const includedShops = new Set();
  for (const bindings of [shops, integrations?.customer?.shops, integrations?.commerce?.shops]) {
    for (const shop of bindings?.values() ?? []) {
      if (shop.workspaceId !== workspaceId || includedShops.has(shop.id)) continue;
      includedShops.add(shop.id);
      items.push({ kind: 'shop', id: shop.id, name: shop.name, platform: shop.platform });
    }
  }
  for (const binding of feishu.values()) {
    if (binding.workspaceId === workspaceId) items.push({ kind: 'feishu', id: binding.id, name: '飞书应用 ' + binding.id, check: binding.check });
  }
  const store = cloudAssets.get(workspaceId.toLowerCase());
  if (store) items.push({ kind: 'webdav', id: 'workspace', name: '工作区 WebDAV', check: store.check });
  return items;
}

async function connectionStates(db, workspace) {
  return rows(db, 'SELECT ' + columns + `,m.credential_revision AS "credentialRevision",m.credentials_updated_at AS "credentialsUpdatedAt"
    FROM merchant_connections c LEFT JOIN merchant_models m
    ON c.kind='model' AND m.workspace_id=c.workspace_id AND m.id=c.connector_id WHERE c.workspace_id=$1`, [workspace]);
}

export async function connectionEnabled(db, workspace, kind, id) {
  const state = await row(db, 'SELECT enabled FROM merchant_connections WHERE workspace_id=$1 AND kind=$2 AND connector_id=$3',
    [workspace, kind, id]);
  return state?.enabled !== false;
}

export async function requireConnection(db, workspace, kind, id) {
  if (!await connectionEnabled(db, workspace, kind, id)) {
    throw new ApiError(409, 'CONNECTION_DISABLED', 'This workspace has disconnected the integration');
  }
}

export async function modelProviders(db, workspace, providers, {includeDisabled=false, accountId, identity=db, lockPolicy=false} = {}) {
  // Read the control-plane policy in the caller's transaction, even when the
  // job lives in a dedicated database. Include local workspace adapters only
  // after resolving the current cloud registry so alias collisions stay closed.
  const allowed = await accountModelAllowlist(identity,providers,accountId,lockPolicy);
  const combined = await withMerchantModels(db,workspace,await cloudModelProviders(identity,providers));
  const disabled = includeDisabled ? [] : await rows(db, "SELECT connector_id AS id FROM merchant_connections WHERE workspace_id=$1 AND kind='model' AND NOT enabled", [workspace]);
  const unavailable = new Set(disabled.map(item => 'model:' + item.id));
  return new Map([...combined].filter(([id,p]) => !unavailable.has(id) && (!p.availableIn || p.availableIn(workspace))
    && (!allowed || !id.startsWith('model:') || allowed.has(id.slice(6)))));
}

async function selectConnection(db, config, request) {
  if (request.context.role !== 'owner') throw new ApiError(403, 'FORBIDDEN', 'Workspace owner required');
  const { kind, id } = request.params;
  const workspace = request.context.workspaceId;
  if (kind === 'model') await lockModelAliases(db,workspace,[id]);
  const directory = kind === 'model' ? {...config, providers:await withMerchantModels(db,workspace,config.providers)} : config;
  const target = provisioned(directory,workspace).find(item => item.kind === kind && item.id === id);
  if (!target) throw notFound('Provisioned connection');
  return target;
}

async function lockState(tx, workspace, { kind, id }) {
  const key = [workspace, kind, id];
  await tx.query('INSERT INTO merchant_connections(workspace_id,kind,connector_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', key);
  return row(tx, 'SELECT ' + columns + ' FROM merchant_connections WHERE workspace_id=$1 AND kind=$2 AND connector_id=$3 FOR UPDATE', key);
}

export function registerMerchantConnections(app, db, config) {
  const base = '/v1/merchant/connections';
  route(app, 'GET', base, { ...options, summary: 'Read approved workspace integrations' }, request => db.transaction(async tx => {
    const workspace = request.context.workspaceId;
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const settings = new Map((await connectionStates(tx, workspace)).map(state => [state.kind + ':' + state.id, state]));
    const unavailable = [];
    const providers = await withMerchantModels(tx,workspace,config.providers,unavailable);
    return { items: [...provisioned({...config,providers},workspace), ...unavailable].map(({ check, ...item }) => {
      const state = settings.get(item.kind + ':' + item.id);
      return { ...item, revision: 0, checkState: 'unverified', checkedAt: null, ...state,
        credentialRevision:item.kind === 'model' ? state?.credentialRevision ?? null : undefined,
        credentialsUpdatedAt:item.kind === 'model' ? state?.credentialsUpdatedAt ?? null : undefined,
        enabled: !item.configurationError && (state?.enabled ?? true),
        canCheck: typeof check === 'function', canEnable: !item.configurationError && canEnable(check, state) };
    }) };
  }));
  route(app, 'POST', base + '/:kind/:id/check', {
    ...options, params, summary: 'Check configured connector authentication without modifying external data',
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async request => {
    const workspace = request.context.workspaceId;
    const {target,started} = await db.transaction(async tx => {
      const target = await selectConnection(tx,config,request);
      if (!target.check) throw new ApiError(409, 'CONNECTION_CHECK_UNAVAILABLE', 'This integration has no read-only probe');
      return {target,started:await lockState(tx,workspace,target)};
    });
    let result = 'reachable';
    try { await target.check(); } catch { result = 'failed'; }
    return db.transaction(async tx => {
      const key = [workspace, target.kind, target.id];
      const saved = await row(tx, `UPDATE merchant_connections SET check_state=$4,checked_at=now(),revision=revision+1
        WHERE workspace_id=$1 AND kind=$2 AND connector_id=$3 AND revision=$5 RETURNING ` + columns,
      [...key, result, started.revision]);
      if (!saved) throw new ApiError(409, 'CONNECTION_CHANGED', 'The connection changed during the check');
      await audit(tx, request, 'workspace', 'connection.checked', target.kind + ':' + target.id, { result });
      return saved;
    });
  });
  route(app, 'PUT', base + '/:kind/:id', {
    ...options, params, body: object({ enabled: bool, revision: integer(0, 2147483646) }),
    summary: 'Connect or disconnect an operator-provisioned integration',
  }, async request => {
    const workspace = request.context.workspaceId;
    return db.transaction(async tx => {
      const target = await selectConnection(tx,config,request);
      const current = await lockState(tx, workspace, target);
      const { enabled, revision } = request.body;
      if (current.revision !== revision) throw new ApiError(409, 'CONNECTION_CHANGED', 'Reload before changing this connection');
      if (enabled === current.enabled) return current;
      if (enabled && !canEnable(target.check, current)) {
        throw new ApiError(409, 'CONNECTION_CHECK_REQUIRED', 'Check the connection before enabling it');
      }
      const saved = await row(tx, `UPDATE merchant_connections SET enabled=$4,revision=revision+1
        WHERE workspace_id=$1 AND kind=$2 AND connector_id=$3 RETURNING ` + columns, [workspace, target.kind, target.id, enabled]);
      await audit(tx, request, 'workspace', 'connection.state-changed', target.kind + ':' + target.id, { enabled });
      return saved;
    });
  });
}
