import { isPlatformOperator } from './cloud-model-providers.js';
import { modelProviders } from './merchant-connections.js';
import { featureAllowed, memberFeatureSettings } from './merchant-features.js';
import { createHash } from 'node:crypto';
import { catalog, modelAlias } from './catalog.js';
import { ApiError, invalid, object, route as httpRoute, text } from './http.js';
import { row } from './db.js';
import { modelBaseUrl, requestProviderStream, requestUpstream } from './model-http.js';
import { merchantModelTransport } from './merchant-model-transport.js';
import { supportsTextStream, streamText } from './model-stream.js';
import {
  agentProtocols, chatContextCharsSchema, defaultChatContextChars, modelChatOptions, validateChatConversation, verifyChatCapabilities,
} from './model-chat.js';
import { generateImage, qwenNativeImagePath, supportsImageQuality } from './model-image.js';
import { pollMapped, runMapped, validateMappedMedia, validateMapping } from './model-mapping.js';
import { generateText, textCapabilities, textPrompt, textRequest } from './model-text.js';
import { utilityCapabilities, runUtility } from './model-utilities.js';
import { pollVideo, startVideo, videoInputLimits } from './model-video.js';
import { configuredVideoOptions, validateVideoOptions, videoInputModes } from './video-options.js';

export const protocols = {
  'openai-embeddings': 'embedding', 'cohere-rerank': 'rerank', 'openai-transcription': 'transcription', 'openai-speech': 'speech',
  'chat-completions': 'text', responses: 'text', 'anthropic-messages': 'text', 'gemini-content': 'text',
  'cohere-chat': 'text', 'ollama-chat': 'text', 'openai-images': 'image', 'gemini-image': 'image',
  'qwen-image': 'image', 'seedream-image': 'image', 'minimax-h3-image': 'image',
  'wan3-video': 'video', 'minimax-h3-video': 'video', 'kling-video': 'video',
  'runway-video': 'video', 'ark-video': 'video', 'wan-video': 'video', 'wan-frames':'video', 'minimax-video': 'video',
};
const pollRevisions = new WeakMap();

export const modelPollRevision = adapter => pollRevisions.get(adapter);
export function restoreModelPollRevision({ definition, key, merchant }) {
  return merchant ? createMerchantModelAdapter(definition, key) : createModelAdapter(definition, { key });
}

const idPattern=modelAlias.pattern;
export const modelIdSchema=modelAlias;
export const supportsModelCheck = protocol => ['chat-completions', 'responses', 'openai-images'].includes(protocol);

function validateParameters(config, capability, params) {
  if (config.kind === 'rerank' && params.topN > params.documents.length) throw invalid('topN exceeds the document count');
  if (capability.id === 'model.chat') {
    validateChatConversation(params);
    verifyChatCapabilities(config, params);
  }
  if (config.kind === 'text' || utilityCapabilities[config.kind]) return;
  const videoMode = capability.id === 'video.compose' && params.assetIds?.length ? 'frame' : videoInputModes[capability.id];
  if (videoMode) validateVideoOptions(config.videoOptions?.[videoMode], params);
  if (config.protocol === 'json-http') return validateMappedMedia(config.mapping, params);
  if (!params.prompt?.trim()) throw invalid('This model requires a prompt');
  const count = params.assetIds?.length ?? 0;
  const limits = videoInputLimits(config);
  if (limits && params.options?.durationSeconds < limits.minSeconds) throw invalid('该模型视频至少需要 ' + limits.minSeconds + ' 秒');
  if (limits?.frameRatioFromImage && count && params.ratio) throw invalid('首帧生视频的画幅由输入图片决定');
  if (config.protocol === 'qwen-image' && (count > 3 || params.format === 'jpg')) throw invalid('千问图像 3.0 最多接收三张参考图，输出格式为 PNG');
  if(config.protocol==='ark-video' && capability.id==='video.skill-seedance-film'){
    if(count>(params.frameMode==='references'?9:2))throw invalid('首尾帧最多两张，多图参考最多九张。');
    return;
  }
  if(config.protocol==='wan-frames'){
    if(count!==2 || params.ratio || params.prompt.length>800)throw invalid('万相首尾帧需要两张有序图片，画幅沿用首帧，描述最多 800 字。');
    return;
  }
  if (config.protocol === 'wan-video' && count) throw invalid('This model route only accepts text input');
  if (config.kind === 'video' && count > 1) throw invalid('This model route accepts at most one first-frame image');
  if (capability.id === 'video.from-image' && count !== 1) throw invalid('Select one first-frame image');
  if (params.templateId) throw invalid('Template execution requires a workflow provider');
  const supportedOptions = config.kind === 'video' ? ['durationSeconds', 'resolution', 'generateAudio'] : [];
  if (Object.keys(params.options ?? {}).some(key => !supportedOptions.includes(key))) throw invalid('Unsupported model option');
  if (params.format && !(config.kind === 'image' ? ['png', 'jpg'] : ['mp4']).includes(params.format)) throw invalid('Unsupported model output format');
  if (config.protocol === 'openai-images' && params.ratio && params.ratio !== '1:1') throw invalid('This route supports explicit square images only');
  if (config.protocol === 'runway-video') {
    const ratios = count ? ['16:9', '9:16', '1:1'] : ['16:9', '9:16'];
    if ((params.ratio && !(config.videoOptions?.[videoMode]?.ratios ?? ratios).includes(params.ratio)) || params.prompt.length > 1000 || params.options?.durationSeconds < 2) throw invalid('Unsupported Runway ratio, duration or prompt length');
  }
  if (config.protocol === 'minimax-video' && params.ratio) throw invalid('This video route does not accept an aspect ratio');
}

function allowed(protocol, kind) {
  if(protocol==='wan-frames')return ['video.skill-wan-generate'];
  if(protocol==='ark-video')return ['video.compose','video.from-image','video.skill-seedance-film'];
  if (utilityCapabilities[kind]) return utilityCapabilities[kind];
  if (protocol === 'json-http' && ['image', 'video'].includes(kind)) {
    return [...catalog.values()].filter(capability => capability.pluginId === kind).map(capability => capability.id);
  }
  if (kind === 'text') return ['model.chat', ...textCapabilities];
  if (kind === 'video') return protocol === 'wan-video' ? ['video.compose'] : ['video.compose', 'video.from-image'];
  return ['image.main-image', 'image.replace-background', 'image.recolor', 'image.outpaint'];
}

function headersFor(config, key) {
  if (!key) return {};
  if (config.protocol === 'anthropic-messages') return { 'x-api-key': key, 'anthropic-version': '2023-06-01' };
  if (config.protocol === 'runway-video') return { authorization: 'Bearer ' + key, 'X-Runway-Version': '2024-11-06' };
  if (config.protocol.startsWith('gemini-')) return { 'x-goog-api-key': key };
  if (config.protocol === 'json-http') {
    const scheme = config.mapping.authScheme ?? 'Bearer';
    return { [config.mapping.authHeader ?? 'authorization']: scheme ? scheme + ' ' + key : key };
  }
  if (config.apiKeyHeader === 'api-key') return { 'api-key': key };
  return { authorization: 'Bearer ' + key };
}

export function installModels(providers, definitions, env = process.env) {
  return registerDefinitions(providers, definitions, env);
}

export const supportedProtocols = protocols;

export function createModelAdapter(definition, { key, workspaceId } = {}) {
  const providers = registerDefinitions(new Map(), [definition], {}, null, key);
  const adapter = providers.get('model:' + definition.id);
  if (workspaceId) {
    adapter.runtimeWorkspaceId = workspaceId.toLowerCase();
    adapter.availableIn = id => id.toLowerCase() === adapter.runtimeWorkspaceId;
  }
  return adapter;
}

export function createMerchantModelAdapter(definition, apiKey, trustedOrigins = process.env.FAI_MERCHANT_MODEL_TRUSTED_ORIGINS) {
  if (!Object.hasOwn(protocols, definition.protocol)) throw new Error('Unknown merchant model protocol');
  if (definition.keyEnv !== undefined) throw new Error('Merchant models require a workspace credential');
  const transport = merchantModelTransport(definition.baseUrl, trustedOrigins);
  const providers = registerDefinitions(new Map(), [{ ...definition, enabled: true }], {}, { ...transport, apiKey });
  return providers.get('model:' + definition.id);
}

function registerDefinitions(providers, definitions, env, merchant, runtimeKey) {
  if (!Array.isArray(definitions)) throw new Error('Model configuration must be an array');
  for (const entry of definitions) {
    if (entry?.enabled === false) continue;
    if (entry?.enabled !== undefined && entry.enabled !== true) throw new Error('Model enabled must be a boolean');
    if (!entry || typeof entry.id !== 'string' || !new RegExp(idPattern).test(entry.id) || providers.has('model:' + entry.id)) throw new Error('Invalid or duplicate model alias');
    if (typeof entry.model !== 'string' || !entry.model.trim() || entry.model.length > 256) throw new Error('Invalid upstream model name');
    if (entry.protocol === 'json-http') validateMapping(entry.mapping);
    else if (!Object.hasOwn(protocols, entry.protocol)) throw new Error('Unknown model protocol');
    if (entry.apiKeyHeader && (entry.protocol !== 'chat-completions' || entry.apiKeyHeader !== 'api-key')) throw new Error('Unsupported model key header');
    const kind = entry.protocol === 'json-http' ? entry.mapping.kind : protocols[entry.protocol];
    const { contextChars = defaultChatContextChars } = entry;
    if (entry.contextChars !== undefined && (kind !== 'text' || !Number.isInteger(contextChars) ||
        contextChars < chatContextCharsSchema.minimum || contextChars > chatContextCharsSchema.maximum)) {
      throw new Error('contextChars must be an integer from 4000 to 48000 on a text model');
    }
    const { base, loopback, fetcher } = merchant ?? modelBaseUrl(entry.baseUrl);
    if (entry.keyEnv !== undefined && (typeof entry.keyEnv !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(entry.keyEnv))) throw new Error('Invalid model keyEnv');
    const key = merchant ? merchant.apiKey : (runtimeKey ?? (entry.keyEnv && env[entry.keyEnv]));
    if (!key && (!loopback || entry.keyEnv)) throw new Error('Missing credentials for model ' + entry.id);
    const supported = allowed(entry.protocol, kind);
    if (entry.protocol === 'json-http' && !entry.capabilities) throw new Error('Specify the supported capabilities for a mapped model');
    const capabilities = entry.capabilities ?? supported;
    if (!Array.isArray(capabilities) || !capabilities.length || capabilities.some(id => !supported.includes(id))) throw new Error('Invalid capabilities for model ' + entry.id);
    const chatOptions = modelChatOptions(entry.protocol, entry);
    const config = { id: entry.id, model: entry.model, protocol: entry.protocol, kind, mapping: entry.mapping, apiKeyHeader: entry.apiKeyHeader,
      ...(entry.protocol === 'chat-completions' && base.hostname === 'api.deepseek.com' ? { deepseek: true } : {}), ...chatOptions };
    if (config.protocol === 'qwen-image') config.nativeImagePath = qwenNativeImagePath(base,config.model);
    const videoOptions = configuredVideoOptions(config, entry.videoOptions, capabilities);
    if (Object.keys(videoOptions).length) config.videoOptions = videoOptions;
    const headers = headersFor(config, key);
    if (entry.streamText!==undefined && typeof entry.streamText!=='boolean') throw new Error('streamText must be a boolean');
    const streaming=entry.streamText===true;
    if (streaming && (!supportsTextStream(config.protocol) || !capabilities.includes('model.chat'))) {
      throw new Error('Text streaming requires a supported streaming protocol with model.chat');
    }
    const videoLimits = videoInputLimits(config);
    const info = { id: config.id, model: config.model, protocol: config.protocol, kind, capabilities: [...new Set(capabilities)],
      ...(videoLimits ? { videoLimits } : {}), ...(config.videoOptions ? { videoOptions } : {}),
      ...(kind === 'text' && capabilities.includes('model.chat')
        ? { toolCalls: config.toolCalls, vision: config.vision, reasoning: config.reasoning, contextChars } : {}),
      streamText: streaming, imageQuality: supportsImageQuality(config) };
    const { toolCalls, vision, reasoning, reasoningFlag, deepseek, ...previousConfig } = config;
    const signatureConfig = { ...previousConfig, videoOptions: entry.videoOptions,
      ...(toolCalls !== agentProtocols.has(entry.protocol) ? { toolCalls } : {}), ...(vision ? { vision } : {}),
      ...(reasoning !== 'off' ? { reasoning, reasoningFlag } : {}) };
    const signature = createHash('sha256').update(JSON.stringify([base.href,signatureConfig,entry.keyEnv,...(streaming?[true]:[])])).digest('hex');
    const call = (path,body,extra,binary=false,timeout) => requestUpstream(new URL(path,base), {
      body, headers: { ...headers, ...extra }, repeatable: body === undefined,
      maxBytes: binary ? 10 * 1024 * 1024 : ['image', 'embedding'].includes(kind) ? 15 * 1024 * 1024 : 512 * 1024,
      binary,timeout:timeout ?? (body===undefined?30000:90000),fetcher,withErrorCode:Boolean(config.nativeImagePath),
    });
    if (entry.checkModels !== undefined && typeof entry.checkModels !== 'boolean') throw new Error('checkModels must be a boolean');
    if (entry.checkModels && !supportsModelCheck(entry.protocol)) {
      throw new Error('checkModels requires a compatible GET /models endpoint');
    }
    const longImageRequest = ['qwen-image', 'seedream-image', 'minimax-h3-image'].includes(config.protocol);
    const adapter = {
      info, signature, loopback, ...(longImageRequest ? { runTimeoutMs: 600000 } : {}),
      supports: capability => capabilities.includes(capability.id),
      validate: (capability, params) => validateParameters(config, capability, params),
      async run(task,payload,{timeout}={}) {
        const request=(path,body,extra,binary)=>call(path,body,extra,binary,timeout ?? adapter.runTimeoutMs);
        if (config.protocol === 'json-http') {
          const prompt = kind === 'text' ? textPrompt(payload) : payload.parameters.prompt;
          return runMapped(config,payload,prompt,request);
        }
        if (utilityCapabilities[kind]) return runUtility(config,payload,request);
        if (payload.assets.some(asset => !['image/png', 'image/jpeg'].includes(asset.mediaType))) throw invalid('Expected a PNG or JPEG image');
        if (kind === 'image') return generateImage(config,payload,request);
        if (kind === 'video') return startVideo(config,payload,request);
        return generateText(config,payload,request);
      },
    };
    if (entry.checkModels) {
      adapter.check = async () => {
        const result = await call('models', undefined, undefined, false, 5000);
        if (!Array.isArray(result?.data) || !result.data.some(item => item?.id === config.model)) {
          throw new Error('Configured model was not listed by the provider');
        }
      };
    }
    if (streaming) adapter.streamText=async (payload,writeChunk)=>{
      const [path,body]=textRequest(config,payload.parameters.messages,payload.parameters);
      const content=await requestProviderStream(new URL(path,base),{headers,body:{...body,stream:true},fetcher});
      return streamText(config,content,writeChunk,payload.parameters);
    };
    if (config.protocol === 'json-http' && entry.mapping.poll) adapter.poll = id => pollMapped(config, id, call);
    else if (config.protocol !== 'json-http' && kind === 'video') adapter.poll = id => pollVideo(config, id, call);
    if (kind === 'video' && adapter.poll) {
      const definition = { ...entry };
      delete definition.sealedKey;
      pollRevisions.set(adapter, { definition: JSON.parse(JSON.stringify(definition)), key, merchant: Boolean(merchant) });
    }
    providers.set('model:' + config.id, adapter);
  }
  return providers;
}

const modelKinds = ['text', 'image', 'video'];
const defaultCapabilities = { text: 'model.chat', image: 'image.main-image', video: 'video.compose' };

export async function accountModelDefaults(db, { workspaceId, accountId }) {
  const settings = await row(db, 'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2', [workspaceId, accountId]);
  return settings?.preferences?.defaultModels ?? {};
}

export function defaultKindForTask(capability) {
  if (capability.execution !== 'gateway' || capability.mediaSkill) return null;
  if (capability.pluginId === 'image' || capability.pluginId === 'video') return capability.pluginId;
  return capability.id === 'model.chat' || capability.pluginId === 'copywriting' ? 'text' : null;
}

export async function visibleModelChoices(db, providers, context, targetCapability) {
    const [available, settings] = await Promise.all([
      modelProviders(db, context.workspaceId, providers, { accountId: context.accountId }), memberFeatureSettings(db, context),
    ]);
    const superAdmin = isPlatformOperator(providers, context.accountId);
    const items = [];
    for (const {info, cloudRegistry} of available.values()) {
      if (!info) continue;
      const capabilities = info.capabilities.filter(id => {
        const capability = catalog.get(id);
        return capability && featureAllowed(settings.get(capability.pluginId), id);
      });
      if (capabilities.length) {
        const defaultCap = catalog.get(capabilities.includes(targetCapability) ? targetCapability : capabilities[0]);
        const creditCost = Number.isInteger(info.creditCost) ? info.creditCost : (defaultCap?.cost ?? null);
        const displayName = info.name || info.model;
        items.push({
          ...info,
          name: displayName,
          model: (!superAdmin && cloudRegistry) ? displayName : info.model,
          creditCost,
          priority: Number.isInteger(info.priority) ? info.priority : 100,
          tier: info.tier || 'standard',
          capabilities,
          imageQuality: info.imageQuality === true,
        });
      }
    }
    return items;
}

export function registerModels(app, providers, db) {
  httpRoute(app, 'GET', '/v1/models', {
    tags: ['Models'], summary: 'List configured upstream model aliases for task submission',
    querystring: object({ capabilityId: { type: 'string', enum: [...catalog.keys()] } }, []),
  }, async request => {
    const [choices, defaults] = await Promise.all([
      visibleModelChoices(db, providers, request.context), accountModelDefaults(db, request.context),
    ]);
    const capabilityId = request.query.capabilityId;
    const items = choices.filter(item => !capabilityId || item.capabilities.includes(capabilityId));
    items.sort((a, b) =>
      Number(defaults[b.kind] === b.id) - Number(defaults[a.kind] === a.id) ||
      (a.priority ?? 100) - (b.priority ?? 100) ||
      a.id.localeCompare(b.id)
    );
    return { items: items.map(item => defaults[item.kind] === item.id ? { ...item, preferred: true } : item) };
  });
  const optionalAlias = { ...modelIdSchema, type: ['string', 'null'] };
  httpRoute(app, 'PUT', '/v1/settings/model-defaults', {
    tags: ['Models'], summary: 'Persist personal text, image and video defaults in the current workspace',
    body: object(Object.fromEntries(modelKinds.map(kind => [kind, optionalAlias]))),
  }, async request => {
    const defaults = request.body;
    const { workspaceId, accountId } = request.context;
    const available = await visibleModelChoices(db, providers, request.context);
    for (const kind of modelKinds) {
      if (defaults[kind] && !available.some(model => model.id === defaults[kind] &&
        model.kind === kind && model.capabilities.includes(defaultCapabilities[kind]))) {
        throw new ApiError(422, 'DEFAULT_MODEL_UNAVAILABLE', '所选默认模型当前不可用于该类型，请重新选择。');
      }
    }
    await db.query(`INSERT INTO account_settings (workspace_id,account_id,preferences) VALUES ($1,$2,$3::jsonb)
      ON CONFLICT (workspace_id,account_id) DO UPDATE SET preferences=account_settings.preferences || EXCLUDED.preferences`,
    [workspaceId, accountId, JSON.stringify({ defaultModels: defaults })]);
    return { defaults };
  });
}
