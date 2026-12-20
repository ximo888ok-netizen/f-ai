import { row, rows } from './db.js';
import { createMerchantModelAdapter, createModelAdapter } from './models.js';
import { approvedCloudHttpOrigin } from './merchant-model-transport.js';
import { supportsTextStream } from './model-stream.js';

const registries = new WeakMap();
export const modelJobVault = providers => registries.get(providers)?.vault;

export function cloudModelAdapter(vault, record, httpOrigin = process.env.FAI_CLOUD_MODEL_HTTP_ORIGIN, vaultScope = null) {
  const scope = vaultScope || ('cloud-model/' + record.id);
  const key = record.api_key_cipher ? vault.open(scope, record.api_key_cipher) : '';
  const definition = {
    id: record.id, model: record.model, protocol: record.protocol, baseUrl: record.base_url,
    streamText: Boolean(record.stream_text) && supportsTextStream(record.protocol),
    vision: Boolean(record.vision), reasoning: record.reasoning || 'off', reasoningFlag: record.reasoning_flag ?? undefined,
  };
  const adapter = approvedCloudHttpOrigin(definition.baseUrl, httpOrigin)
    ? createMerchantModelAdapter(definition, key, httpOrigin)
    : createModelAdapter(definition, { key });
  const creditCost = Number.isInteger(record.credit_cost) ? record.credit_cost : null;
  const priority = Number.isInteger(record.priority) ? record.priority : 100;
  const tier = typeof record.tier === 'string' && record.tier.trim() ? record.tier.trim() : 'standard';
  adapter.cloudRegistry = true;
  adapter.cloudLabel = record.label;
  adapter.cloudCreditCost = creditCost;
  adapter.cloudPriority = priority;
  adapter.cloudTier = tier;
  if (adapter.info) {
    adapter.info.name = record.label;
    adapter.info.creditCost = creditCost;
    adapter.info.priority = priority;
    adapter.info.tier = tier;
  }
  return adapter;
}

export function buildModelWithPackages(vault, record, packagesById, httpOrigin = process.env.FAI_CLOUD_MODEL_HTTP_ORIGIN) {
  const boundIds = Array.isArray(record.package_ids) ? record.package_ids.filter(Boolean) : [];
  if (boundIds.length) {
    const activePkgs = boundIds
      .map(id => packagesById.get(id))
      .filter(pkg => pkg && pkg.enabled)
      .sort((a, b) => (a.priority - b.priority) || a.id.localeCompare(b.id));
    if (!activePkgs.length) return null;
    const routes = [];
    for (const pkg of activePkgs) {
      try {
        const pkgAdapter = cloudModelAdapter(
          vault,
          { ...record, base_url: pkg.base_url, api_key_cipher: pkg.api_key_cipher },
          httpOrigin,
          'cloud-package/' + pkg.id,
        );
        routes.push({ packageId: pkg.id, packageName: pkg.name, priority: pkg.priority, adapter: pkgAdapter });
      } catch {
        // Skip misconfigured package route so healthy packages remain usable.
      }
    }
    if (!routes.length) return null;
    const primary = routes[0].adapter;
    primary.packageRoutes = routes;
    primary.activePackageId = routes[0].packageId;
    return primary;
  }
  const direct = cloudModelAdapter(vault, record, httpOrigin, 'cloud-model/' + record.id);
  direct.packageRoutes = [{ packageId: '__direct__', packageName: '独立直连', priority: 1, adapter: direct }];
  direct.activePackageId = '__direct__';
  return direct;
}

export async function bindCloudModelProviders(control, providers, vault, platformOperatorIds) {
  registries.set(providers, { control, vault, platformOperatorIds, cache: new Map() });
  await refreshCloudModelProviders(control, providers);
}

export async function refreshCloudModelProviders(control, providers) {
  const registry = registries.get(providers);
  if (!registry) return;
  registry.cache.clear();
  for (const [id, adapter] of [...providers.entries()]) {
    if (adapter?.cloudRegistry) providers.delete(id);
  }
  for (const [id, adapter] of await cloudModelProviders(control, providers)) {
    if (adapter.cloudRegistry) providers.set(id, adapter);
  }
}

async function controlSource(db, registry) {
  if (!registry || db === registry.control) return db;
  const dedicated = await row(db, 'SELECT 1 FROM dedicated_database_identity WHERE singleton');
  return dedicated ? registry.control : db;
}

export async function accountModelAllowlist(db, providers, accountId, lock=false) {
  const registry = registries.get(providers);
  if (!accountId || registry?.platformOperatorIds.has(accountId.toLowerCase())) return null;
  const source = await controlSource(db, registry);
  const policy = await row(source, 'SELECT allowed_models FROM account_cloud_policies WHERE account_id=$1'+(lock?' FOR SHARE':''), [accountId]);
  const allowed = policy?.allowed_models;
  return Array.isArray(allowed) && !allowed.includes('*') ? new Set(allowed) : null;
}

export function isPlatformOperator(providers, accountId) {
  const registry = registries.get(providers);
  return Boolean(accountId && registry?.platformOperatorIds?.has(accountId.toLowerCase()));
}

// Resolves all enabled cloud models along with their ordered A->B->C->D package routes.
export async function cloudModelProviders(db, providers) {
  const registry = registries.get(providers);
  if (!registry) return new Map(providers);
  const current = new Map([...providers].filter(([, adapter]) => !adapter.cloudRegistry));
  const source = await controlSource(db, registry);
  const [records, packages] = await Promise.all([
    rows(source, 'SELECT * FROM cloud_model_registry WHERE enabled ORDER BY priority ASC, updated_at ASC, id ASC'),
    rows(source, 'SELECT * FROM cloud_api_packages ORDER BY priority ASC, updated_at ASC, id ASC'),
  ]);
  const packagesById = new Map(packages.map(pkg => [pkg.id, pkg]));
  const nextCache = new Map();
  for (const record of records) {
    const id = 'model:' + record.id;
    if (current.has(id)) continue;
    const boundPkgs = Array.isArray(record.package_ids)
      ? record.package_ids.map(pid => packagesById.get(pid)).filter(Boolean)
      : [];
    const snapshot = JSON.stringify([record, boundPkgs]);
    let entry = registry.cache.get(id);
    if (entry?.snapshot !== snapshot) {
      try {
        const adapter = buildModelWithPackages(registry.vault, record, packagesById);
        if (!adapter) continue;
        entry = { snapshot, adapter };
      } catch { continue; }
    }
    nextCache.set(id, entry);
    current.set(id, entry.adapter);
  }
  registry.cache = nextCache;
  return current;
}
