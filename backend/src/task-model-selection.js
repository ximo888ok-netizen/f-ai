import { ApiError } from './http.js';
import { modelProviders } from './merchant-connections.js';
import { lockModelAliases } from './merchant-model-locks.js';
import { accountModelDefaults, defaultKindForTask } from './models.js';
import { matchingProviders, providerFor, taskProvider } from './providers.js';
import { voiceModelFields } from './voice-turn.js';

export async function selectTaskProvider(tx, context, providers, capability, input) {
  const {workspaceId} = context;
  const {modelId,parameters} = input;
  const kind = modelId === undefined ? defaultKindForTask(capability) : null;
  const defaultId = kind ? (await accountModelDefaults(tx,context))[kind] : null;
  let selectedId = modelId ?? defaultId ?? undefined;
  const stream = capability.id === 'model.chat' && parameters.stream === true;
  let dependencies = selectedId === undefined ? [] : [selectedId];
  if (capability.id === 'model.voice-turn') {
    dependencies = voiceModelFields.map(field => parameters[field]);
  } else if (capability.execution === 'gateway' && selectedId === undefined) {
    // The first read discovers the implicit choice. Only the second read under
    // its lock may supply an adapter or signature for that model.
    const candidates = await modelProviders(tx,workspaceId,providers,{accountId:context.accountId,capability});
    const choice = providerFor(candidates,capability,undefined,stream);
    if (!choice.startsWith('model:')) return {providerId:choice,provider:taskProvider(candidates,choice)};
    selectedId = choice.slice(6);
    dependencies = [selectedId];
  }
  await lockModelAliases(tx,workspaceId,dependencies,true);
  const current = await modelProviders(tx,workspaceId,providers,{accountId:context.accountId,capability});
  if (defaultId && !matchingProviders(current,capability).some(id =>
    id === 'model:'+defaultId && (!stream || typeof current.get(id).streamText === 'function'))) {
    throw new ApiError(422,'DEFAULT_MODEL_UNAVAILABLE','默认模型暂不可用于此任务，请选择兼容模型或修改默认设置。');
  }
  const providerId = providerFor(current,capability,selectedId,stream);
  return {providerId,provider:taskProvider(current,providerId)};
}
