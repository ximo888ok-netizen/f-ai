import { modelJobVault } from './cloud-model-providers.js';
import { modelProviders } from './merchant-connections.js';
import { taskProvider } from './providers.js';
import { ProviderError } from './model-http.js';
import { modelPollRevision, restoreModelPollRevision } from './models.js';

const scope = task => JSON.stringify(['video-poll', 1, task.workspace_id, task.id, task.provider_id, task.input.modelSignature]);
export const unavailableJobRevision = () => new ProviderError('MODEL_JOB_CONFIGURATION_UNAVAILABLE');

export function sealJobRevision(providers, task, provider) {
  const revision = modelPollRevision(provider);
  const vault = modelJobVault(providers);
  return revision && vault ? vault.seal(scope(task), JSON.stringify(revision)) : null;
}

function openJobRevision(providers, task) {
  try {
    const vault = modelJobVault(providers);
    return restoreModelPollRevision(JSON.parse(vault.open(scope(task), task.provider_poll_snapshot)));
  } catch {
    throw unavailableJobRevision();
  }
}

export function checkProvider(provider, task, capability) {
  if (!capability || !provider?.supports(capability)) throw new ProviderError('CAPABILITY_UNAVAILABLE');
  if (provider.signature && task.input.modelSignature !== provider.signature) throw new ProviderError('MODEL_CONFIGURATION_CHANGED');
}

export async function acceptedProvider(db, providers, task, capability) {
  try {
    if (task.provider_poll_snapshot && modelJobVault(providers)) {
      const provider = openJobRevision(providers, task);
      if (!provider?.supports(capability) || typeof provider.poll !== 'function') throw unavailableJobRevision();
      return provider;
    }
    // Historic jobs and standalone, environment-configured workers without a
    // cloud vault may only use an exact matching current revision. An unreadable
    // envelope in a configured vault always fails closed above.
    if (!task.input.modelSignature) throw unavailableJobRevision();
    const available = await modelProviders(db, task.workspace_id, providers, { includeDisabled: true, capability });
    let provider = taskProvider(available, task.provider_id);
    if (Array.isArray(provider?.packageRoutes)) {
      // Older secondary-route jobs only stored the model signature and rejected
      // package IDs. Never poll a different route just because its priority rose.
      const tried = new Set(task.input.triedPackages ?? []);
      const matches = provider.packageRoutes.filter(route=>!tried.has(route.packageId) &&
        route.adapter.signature===task.input.modelSignature);
      if (matches.length!==1) throw unavailableJobRevision();
      provider = matches[0].adapter;
    }
    checkProvider(provider, task, capability);
    if (provider.signature!==task.input.modelSignature || typeof provider.poll !== 'function') throw unavailableJobRevision();
    return provider;
  } catch (error) {
    if (error instanceof ProviderError) throw unavailableJobRevision();
    throw error;
  }
}
