import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { row, rows } from './db.js';
import { ApiError, bool, choice, invalid, notFound, object, route, text } from './http.js';
import { modelBaseUrl, ProviderError, requestUpstream } from './model-http.js';
import { createModelAdapter, modelIdSchema, supportedProtocols } from './models.js';
import { qwenNativeImagePath } from './model-image.js';
import { dashScopeVideoBase, wanVideoError, wanVideoPath } from './model-video.js';
import { supportsTextStream } from './model-stream.js';
import {
  agentProtocols, chatContextCharsSchema, defaultChatContextChars, modelChatOptions, reasoningFlagPattern, reasoningModes,
} from './model-chat.js';
import { createExaSearch } from './web-search.js';
import { cleanCatalogUrl, discoverRuntimeModels } from './runtime-model-discovery.js';

const tags = ['Runtime models'];
const root = '/v1/settings/model-configs';
const searchProtocol = 'exa-search';
const validProtocols = [...Object.keys(supportedProtocols), searchProtocol];

export const modelPresets = [
  { id: 'deepseek-chat', label: 'DeepSeek 文本对话（OpenAI 兼容）', kind: 'text', protocol: 'chat-completions', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', streamText: true, reasoning: 'native' },
  { id: 'openai-chat', label: 'OpenAI / 兼容中转站 文本对话', kind: 'text', protocol: 'chat-completions', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', streamText: true, vision: true },
  { id: 'qwen-chat', label: '通义千问 文本对话（百炼兼容模式）', kind: 'text', protocol: 'chat-completions', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', streamText: true, reasoning: 'chat-completions-flag', reasoningFlag: 'enable_thinking' },
  { id: 'gemini-chat', label: 'Google Gemini 文本对话', kind: 'text', protocol: 'gemini-content', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash', streamText: false },
  { id: 'claude-chat', label: 'Anthropic Claude 文本对话', kind: 'text', protocol: 'anthropic-messages', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514', streamText: true, vision: true, reasoning: 'native' },
  { id: 'ollama-local', label: '本地 Ollama 对话（免密钥）', kind: 'text', protocol: 'ollama-chat', baseUrl: 'http://127.0.0.1:11434/api', model: 'qwen2.5:7b', streamText: false },
  { id: 'openai-image', label: 'OpenAI / 兼容接口 图片生成', kind: 'image', protocol: 'openai-images', baseUrl: 'https://api.openai.com/v1', model: 'gpt-image-1', streamText: false },
  { id: 'gemini-image', label: 'Google Gemini 图片生成', kind: 'image', protocol: 'gemini-image', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash-image', streamText: false },
  { id: 'seedream-image', label: '火山方舟 豆包 Seedream 图片生成', kind: 'image', protocol: 'seedream-image', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedream-5-5-261028', streamText: false },
  { id: 'minimax-image', label: 'MiniMax H3 图片生成', kind: 'image', protocol: 'minimax-h3-image', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-H3-Image', streamText: false },
  { id: 'seedance-video', label: '火山方舟 豆包 Seedance 视频生成', kind: 'video', protocol: 'ark-video', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-5-260628', streamText: false },
  { id: 'minimax-video', label: 'MiniMax H3 视频生成', kind: 'video', protocol: 'minimax-h3-video', baseUrl: 'https://api.minimax.cn/v2', model: 'MiniMax-H3', streamText: false },
  { id: 'kling-video', label: '可灵 Kling 视频生成', kind: 'video', protocol: 'kling-video', baseUrl: 'https://api-beijing.klingai.com', model: 'kling-4.0', streamText: false },
  { id: 'runway-video', label: 'Runway 视频生成', kind: 'video', protocol: 'runway-video', baseUrl: 'https://api.dev.runwayml.com/v1', model: 'gen4_turbo', streamText: false },
  { id: 'exa-web-search', label: 'Exa 联网检索', kind: 'search', protocol: searchProtocol, baseUrl: 'https://api.exa.ai', model: 'exa', streamText: false },
];

export async function createModelVault({ stateDir, secretHex = process.env.FAI_MODEL_SECRET_KEY } = {}) {
  let key;
  if (secretHex) {
    if (!/^[0-9a-f]{64}$/i.test(secretHex)) throw new Error('FAI_MODEL_SECRET_KEY must be a 64-character hex string');
    key = Buffer.from(secretHex, 'hex');
  } else if (stateDir) {
    await mkdir(stateDir, { recursive: true });
    const file = join(stateDir, 'model-vault.key');
    try {
      const existing = (await readFile(file, 'utf8')).trim();
      if (!/^[0-9a-f]{64}$/i.test(existing)) throw new Error('Corrupted desktop model vault key');
      key = Buffer.from(existing, 'hex');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      key = randomBytes(32);
      await writeFile(file, key.toString('hex') + '\n', { mode: 0o600, flag: 'wx' }).catch(async err => {
        if (err.code !== 'EEXIST') throw err;
        const retry = (await readFile(file, 'utf8')).trim();
        key = Buffer.from(retry, 'hex');
      });
    }
  } else {
    key = randomBytes(32);
  }
  return {
    seal(scope, plaintext) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(scope));
      return Buffer.concat([iv, cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
    },
    open(scope, value) {
      const data = Buffer.from(value, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAAD(Buffer.from(scope));
      decipher.setAuthTag(data.subarray(-16));
      return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8');
    },
  };
}

export function createWebSearchRegistry(defaultSearch = null) {
  const byWorkspace = new Map();
  return {
    set(workspaceId, searchFn) {
      const key = workspaceId.toLowerCase();
      if (searchFn) byWorkspace.set(key, searchFn);
      else byWorkspace.delete(key);
    },
    resolve(workspaceId) {
      return (workspaceId && byWorkspace.get(workspaceId.toLowerCase())) || defaultSearch || null;
    },
  };
}

function maskKey(value) {
  if (!value) return '';
  if (value.length <= 8) return '****';
  return value.slice(0, 3) + '****' + value.slice(-4);
}

function chatOptionsFromRecord(record) {
  return { toolCalls: record.tool_calls ?? undefined, vision: record.vision ?? false, reasoning: record.reasoning ?? 'off',
    reasoningFlag: record.reasoning_flag ?? undefined };
}

function scopeFor(workspaceId, id) {
  return workspaceId.toLowerCase() + '/' + id;
}

function kindFor(protocol) {
  return protocol === searchProtocol ? 'search' : supportedProtocols[protocol];
}

function applyRuntimeRow(providers, webSearchRegistry, vault, record) {
  const workspaceId = record.workspace_id.toLowerCase();
  const key = record.api_key_cipher ? vault.open(scopeFor(workspaceId, record.id), record.api_key_cipher) : '';
  if (record.protocol === searchProtocol) {
    webSearchRegistry?.set(workspaceId, record.enabled && key ? createExaSearch(key) : null);
    return;
  }
  const providerKey = 'model:' + record.id;
  const existing = providers.get(providerKey);
  if (existing && existing.runtimeWorkspaceId !== workspaceId) return;
  if (!record.enabled) {
    if (existing?.runtimeWorkspaceId === workspaceId) providers.delete(providerKey);
    return;
  }
  const adapter = createModelAdapter({
    id: record.id,
    protocol: record.protocol,
    model: record.model,
    baseUrl: record.base_url,
    streamText: Boolean(record.stream_text),
    apiKeyHeader: record.api_key_header || undefined,
    ...(kindFor(record.protocol) === 'text' ? { contextChars: record.context_chars } : {}),
    ...chatOptionsFromRecord(record),
  }, { key, workspaceId, runtime: true });
  providers.set(providerKey, adapter);
}

export async function loadRuntimeModelConfigs(db, providers, vault, webSearchRegistry) {
  const records = await rows(db, `SELECT ${configColumns} FROM workspace_model_configs ORDER BY updated_at ASC, id ASC`);
  let loaded = 0;
  for (const record of records) {
    try {
      applyRuntimeRow(providers, webSearchRegistry, vault, record);
      if (record.enabled) loaded++;
    } catch {
      // Skip records whose vault key changed (e.g. restored without key file) instead of crashing boot.
    }
  }
  return loaded;
}

function formatRecord(r) {
  return {
    id: r.id,
    protocol: r.protocol,
    kind: kindFor(r.protocol),
    model: r.model,
    baseUrl: r.base_url,
    hasKey: Boolean(r.api_key_cipher),
    keyHint: r.key_hint || '',
    streamText: Boolean(r.stream_text),
    ...(kindFor(r.protocol) === 'text' ? { contextChars: r.context_chars ?? defaultChatContextChars } : {}),
    toolCalls: r.tool_calls ?? agentProtocols.has(r.protocol),
    vision: Boolean(r.vision),
    reasoning: r.reasoning ?? 'off',
    reasoningFlag: r.reasoning_flag ?? null,
    apiKeyHeader: r.api_key_header ?? null,
    enabled: Boolean(r.enabled),
    updatedAt: r.updated_at,
  };
}

function computeReadiness(providers, webSearchRegistry, workspaceId) {
  const kinds = new Set();
  for (const provider of providers.values()) {
    if (provider.info && (!provider.availableIn || provider.availableIn(workspaceId))) {
      kinds.add(provider.info.kind);
    }
  }
  return {
    text: kinds.has('text'),
    image: kinds.has('image'),
    video: kinds.has('video'),
    webSearch: Boolean(webSearchRegistry?.resolve(workspaceId)),
  };
}

const configColumns = `workspace_id, id, protocol, model, base_url, api_key_cipher, key_hint, stream_text, api_key_header,
  enabled, updated_at, tool_calls, vision, reasoning, reasoning_flag, context_chars`;
const fingerprint = value => createHash('sha256').update(value).digest('hex');

async function importModelCatalog(db, providers, vault, webSearchRegistry, workspaceId, base, key, keyHeader, definitions) {
  const prefix = 'auto-' + fingerprint(workspaceId.toLowerCase() + '|' + base.href).slice(0, 12) + '-';
  const imported = definitions.map(definition => ({
    ...definition,
    id: prefix + fingerprint(definition.protocol + '|' + definition.model).slice(0, 18),
    streamText: supportsTextStream(definition.protocol),
    apiKeyHeader: keyHeader || undefined,
  }));
  for (const definition of imported) createModelAdapter(definition, { key, workspaceId, runtime: true });
  const { saved, retired } = await db.transaction(async tx => {
    const existing = await rows(tx, `SELECT ${configColumns} FROM workspace_model_configs
      WHERE workspace_id=$1 FOR UPDATE`, [workspaceId]);
    const manual = new Set(existing.filter(item => !item.id.startsWith(prefix))
      .map(item => [item.protocol, item.model, cleanCatalogUrl(item.base_url).href].join('|')));
    const saved = [];
    for (const item of imported) {
      if (manual.has([item.protocol, item.model, item.baseUrl].join('|'))) continue;
      const cipher = key ? vault.seal(scopeFor(workspaceId, item.id), key) : null;
      saved.push(await row(tx, `INSERT INTO workspace_model_configs
        (workspace_id, id, protocol, model, base_url, api_key_cipher, key_hint, stream_text, api_key_header, enabled, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,now())
        ON CONFLICT (workspace_id,id) DO UPDATE SET
          protocol=EXCLUDED.protocol, model=EXCLUDED.model, base_url=EXCLUDED.base_url,
          api_key_cipher=EXCLUDED.api_key_cipher, key_hint=EXCLUDED.key_hint,
          stream_text=EXCLUDED.stream_text, api_key_header=EXCLUDED.api_key_header, enabled=true, updated_at=now()
        RETURNING ${configColumns}`,
      [workspaceId, item.id, item.protocol, item.model, item.baseUrl, cipher, maskKey(key), item.streamText, keyHeader || null]));
    }
    const present = new Set(saved.map(item => item.id));
    const retired = [];
    for (const item of existing.filter(item => item.enabled && item.id.startsWith(prefix) && !present.has(item.id))) {
      retired.push(await row(tx, `UPDATE workspace_model_configs SET enabled=false, updated_at=now()
        WHERE workspace_id=$1 AND id=$2 RETURNING ${configColumns}`, [workspaceId, item.id]));
    }
    return { saved, retired };
  });
  for (const record of [...saved, ...retired]) applyRuntimeRow(providers, webSearchRegistry, vault, record);
  return { saved: saved.length, retired: retired.length, readiness: computeReadiness(providers, webSearchRegistry, workspaceId) };
}

async function probeConfig(record, key) {
  if (record.protocol === searchProtocol) {
    if (!key) throw invalid('请先填写 Exa API Key');
    const search = createExaSearch(key);
    await search('test', 1);
    return { ok: true, mode: 'search', message: 'Exa 联网检索连通正常' };
  }
  const adapter = createModelAdapter({
    id: record.id,
    protocol: record.protocol,
    model: record.model,
    baseUrl: record.base_url,
    streamText: false,
    apiKeyHeader: record.api_key_header || undefined,
  }, { key, runtime: true });
  const { base } = modelBaseUrl(record.base_url);
  const videoBase = dashScopeVideoBase(base,record.protocol);
  if (videoBase) {
    let code, status;
    try {
      const data = await requestUpstream(new URL(wanVideoPath(record.protocol),videoBase), {
        // DashScope requires the async header to create a video task.
        headers:{authorization:'Bearer ' + key},
        body:{model:record.model,input:{}},
        timeout:10000,withErrorCode:true,
      });
      code = data?.output?.code ?? data?.code;
      status = 200;
    } catch (error) {
      if (!(error instanceof ProviderError) || !error.status) throw error;
      code = error.providerCode;
      status = error.status;
    }
    const providerCode = typeof code === 'string' && /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(code) ? code : undefined;
    const errorCode = wanVideoError(providerCode,status);
    if ((status === 200 && !providerCode) || ([200,400,422].includes(status) &&
        /^(?:InvalidParameter|MissingParameter|InputRequired|UnsupportedOperation)(?:[._-]|$)/i.test(providerCode ?? ''))) {
      return {ok:true,mode:'video-endpoint',message:'万相视频接口已响应。本次只检查连通，模型开通状态和实际出片仍需确认。',upstreamStatus:status,providerCode};
    }
    const details = {
      VIDEO_PROVIDER_NOT_ACTIVATED:'百炼账号尚未开通所选万相视频模型。请在密钥所属地域的百炼模型广场开通该模型后重试。',
      VIDEO_PROVIDER_BILLING:'百炼拒绝计费。请在百炼费用中心核对余额、欠费和免费额度限制。',
      VIDEO_PROVIDER_MODEL:'当前百炼业务空间或密钥没有该视频模型的调用资格。请到模型广场核对是否已开通，并核对业务空间和密钥授权。',
      VIDEO_PROVIDER_AUTH:'百炼拒绝鉴权。请核对视频模型的 API Key、计费方案和业务空间地域。',
      VIDEO_PROVIDER_ENDPOINT:'百炼未找到视频入口。请核对业务空间专属 API 地址和模型 ID。',
      VIDEO_PROVIDER_THROTTLED:'百炼视频接口正在限流。请稍后再测试或检查调用配额。',
    };
    return {ok:false,code:errorCode,upstreamStatus:status,providerCode,
      message:(details[errorCode] ?? '万相视频接口返回了预期外的结果。') +
        '（HTTP ' + status + (providerCode ? ' · ' + providerCode : '') + '）'};
  }
  const nativeImagePath = record.protocol === 'qwen-image' && qwenNativeImagePath(base,record.model);
  if (nativeImagePath) {
    const rejectedEmptyInput = value => /^(?:InvalidParameter|MissingParameter|InputRequired)(?:[._-]|$)/i.test(value ?? '');
    let code, status;
    try {
      const data = await requestUpstream(new URL(nativeImagePath,base), {
        headers:{authorization:'Bearer ' + key},
        body:{model:record.model,input:{messages:[]}},
        timeout:10000,withErrorCode:true,
      });
      code = data?.code;
      status = 200;
    } catch (error) {
      if (!(error instanceof ProviderError) || !error.status) throw error;
      code = error.providerCode;
      status = error.status;
    }
    if ([200,400,422].includes(status) && rejectedEmptyInput(code)) {
      return {ok:true,mode:'image-endpoint',message:'阿里云百炼原生出图接口已进入参数校验，测试未提交图片生成。'};
    }
    const safeCode = typeof code === 'string' && /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(code) ? ' · ' + code : '';
    if (status === 401 || status === 403) {
      return {ok:false,code:'IMAGE_PROVIDER_AUTH',message:'百炼拒绝了图像接口鉴权（HTTP ' + status + safeCode + '），请核对密钥、业务空间和模型权限。'};
    }
    return {ok:false,code:'IMAGE_PROBE_REJECTED',message:'百炼出图接口探测返回 HTTP ' + status + safeCode + '。'};
  }
  if (['chat-completions', 'responses', 'openai-images'].includes(record.protocol)) {
    const authHeader = record.api_key_header === 'api-key'
      ? (key ? { 'api-key': key } : {})
      : (key ? { authorization: 'Bearer ' + key } : {});
    try {
      const listing = await requestUpstream(new URL('models', base), { headers: authHeader, repeatable: true, timeout: 10000 });
      const listed = Array.isArray(listing?.data) && listing.data.some(item => item?.id === record.model);
      return {
        ok: true,
        mode: 'models',
        message: listed
          ? '鉴权通过，且接口模型列表中包含 ' + record.model
          : '接口鉴权通过（未在 /models 列表显式匹配到 ' + record.model + '，如为中转站或自定义部署可直接使用）',
      };
    } catch (error) {
      if (adapter.info.kind !== 'text') throw error;
    }
  }
  if (adapter.info.kind === 'text') {
    await adapter.run(null, {
      capabilityId: 'model.chat',
      mode: 'chat',
      parameters: { messages: [{ role: 'user', content: 'hi' }] },
      assets: [],
    }, { timeout: 15000 });
    return { ok: true, mode: 'chat', message: '文本模型对话探测成功' };
  }
  // For image/video protocols without a free /models endpoint, verify TLS + host reachability without burning generation credits.
  try {
    const response = await fetch(base, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(8000) });
    await response.body?.cancel();
    return { ok: true, mode: 'endpoint', message: '服务端点可达（HTTP ' + response.status + '），提交实际生图/生视频任务时将校验模型配额' };
  } catch {
    throw new ProviderError('PROVIDER_UNREACHABLE', true);
  }
}

export function registerRuntimeModels(app, db, providers, vault, webSearchRegistry) {
  const options = { manager: true, tags };

  route(app, 'GET', root, {
    ...options,
    summary: 'List workspace runtime model API configurations and closed-loop readiness',
  }, async request => {
    const { workspaceId } = request.context;
    const records = await rows(db, `SELECT ${configColumns} FROM workspace_model_configs
      WHERE workspace_id = $1 ORDER BY updated_at DESC, id ASC`, [workspaceId]);
    const builtin = [];
    for (const provider of providers.values()) {
      if (provider.info && !provider.runtimeWorkspaceId && (!provider.availableIn || provider.availableIn(workspaceId))) {
        builtin.push({
          id: provider.info.id,
          protocol: provider.info.protocol,
          kind: provider.info.kind,
          model: provider.info.model,
        });
      }
    }
    return {
      items: records.map(formatRecord),
      builtin,
      readiness: computeReadiness(providers, webSearchRegistry, workspaceId),
      presets: modelPresets,
    };
  });

  route(app, 'POST', root + '/discover', {
    ...options,
    accountRateLimit: 8,
    summary: 'Read the configured supplier catalog and register recognized models',
    body: object({
      sourceId: modelIdSchema,
      baseUrl: text(500),
      apiKey: text(512, 0),
      protocol: choice(...validProtocols),
      apiKeyHeader: choice('', 'api-key'),
      save: bool,
    }, []),
  }, async request => {
    const { workspaceId } = request.context;
    const { sourceId, save = true } = request.body;
    let { baseUrl, apiKey = '', protocol = 'chat-completions', apiKeyHeader = '' } = request.body;
    if (sourceId) {
      const source = await row(db, `SELECT ${configColumns} FROM workspace_model_configs WHERE workspace_id=$1 AND id=$2`, [workspaceId, sourceId]);
      if (!source) throw notFound('Model configuration');
      if (baseUrl || apiKey) throw invalid('已有密钥只能用于原配置的 API 地址。');
      baseUrl = source.base_url;
      protocol = source.protocol;
      apiKeyHeader = source.api_key_header ?? '';
      try {
        apiKey = source.api_key_cipher ? vault.open(scopeFor(workspaceId, sourceId), source.api_key_cipher) : '';
      } catch {
        throw new ApiError(409, 'MODEL_KEY_UNREADABLE', '请重新保存本机 API 密钥后再获取模型。');
      }
    }
    if (!baseUrl || protocol === searchProtocol) throw invalid('请选择文字、图片或视频供应商，并填写 API 根地址。');
    const base = cleanCatalogUrl(baseUrl);
    const { loopback } = modelBaseUrl(base.href);
    const key = apiKey.trim();
    if (!key && !loopback) throw invalid('请先填写供应商 API Key。');
    const { definitions, count, unsupported } = await discoverRuntimeModels(base, key, protocol, apiKeyHeader);
    const byKind = { text: 0, image: 0, video: 0 };
    for (const definition of definitions) byKind[kindFor(definition.protocol)]++;
    const result = save ? await importModelCatalog(db, providers, vault, webSearchRegistry, workspaceId, base, key, apiKeyHeader, definitions)
      : { saved: 0, retired: 0, readiness: computeReadiness(providers, webSearchRegistry, workspaceId) };
    return { ...result, byKind, count, unsupported, models: definitions };
  });

  route(app, 'PUT', root + '/:id', {
    ...options,
    accountRateLimit: 30,
    summary: 'Save and hot-reload a workspace model or search API configuration',
    params: object({ id: modelIdSchema }),
    body: object({
      protocol: choice(...validProtocols),
      model: text(256),
      baseUrl: text(500),
      apiKey: text(512, 0),
      streamText: bool,
      toolCalls: bool,
      vision: bool,
      contextChars: { ...chatContextCharsSchema,
        description: 'Character budget for agent attachment excerpts on text models. Omit to retain the saved limit.' },
      reasoning: choice(...reasoningModes),
      reasoningFlag: { ...text(48), pattern: reasoningFlagPattern },
      apiKeyHeader: choice('', 'api-key'),
      enabled: bool,
    }, ['protocol', 'model', 'baseUrl']),
  }, async request => {
    const { workspaceId } = request.context;
    const { id } = request.params;
    const { protocol, model, baseUrl, apiKey, streamText = false, enabled = true } = request.body;
    const cleanModel = model.trim();
    const cleanUrl = baseUrl.trim();
    if (!cleanModel) throw invalid('模型名称不能为空');

    let parsed;
    try { parsed = modelBaseUrl(cleanUrl); }
    catch { throw invalid('API 地址必须为合法的 HTTPS 地址（或本机 localhost / 127.0.0.1 HTTP 地址），不能包含查询参数或内嵌账号密码'); }

    const effectiveStream = protocol !== searchProtocol && supportsTextStream(protocol) ? Boolean(streamText) : false;

    if (protocol !== searchProtocol) {
      const existingProvider = providers.get('model:' + id);
      if (existingProvider && existingProvider.runtimeWorkspaceId !== workspaceId.toLowerCase()) {
        throw new ApiError(409, 'MODEL_ALIAS_CONFLICT', '该模型别名已被部署内置配置或其他工作区占用，请更换别名');
      }
    }

    const prior = await row(db, `SELECT ${configColumns} FROM workspace_model_configs
      WHERE workspace_id = $1 AND id = $2`, [workspaceId, id]);
    const sameProtocol = prior?.protocol === protocol;
    const isText = kindFor(protocol) === 'text';
    if (!isText && request.body.contextChars !== undefined) throw invalid('仅文本模型支持引用资料预算');
    const contextChars = request.body.contextChars ?? prior?.context_chars ?? defaultChatContextChars;
    const apiKeyHeader = request.body.apiKeyHeader ?? (sameProtocol ? prior.api_key_header : null) ?? '';
    if (apiKeyHeader && (protocol !== 'chat-completions' || apiKeyHeader !== 'api-key')) {
      throw invalid('仅 OpenAI 兼容对话协议支持 api-key 请求头');
    }
    const previousOptions = sameProtocol ? chatOptionsFromRecord(prior) : {};
    const reasoning = request.body.reasoning ?? previousOptions.reasoning;
    const chatOptions = {
      toolCalls: request.body.toolCalls ?? previousOptions.toolCalls,
      vision: request.body.vision ?? previousOptions.vision,
      reasoning,
      reasoningFlag: request.body.reasoningFlag ?? (reasoning === 'chat-completions-flag' ? previousOptions.reasoningFlag : undefined),
    };
    try { modelChatOptions(protocol, chatOptions); }
    catch (error) { throw invalid(error.message); }
    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    let keyPlain = trimmedKey;
    let keyCipher = prior?.api_key_cipher ?? null;
    let keyHint = prior?.key_hint ?? '';

    if (trimmedKey) {
      keyCipher = vault.seal(scopeFor(workspaceId, id), trimmedKey);
      keyHint = maskKey(trimmedKey);
    } else if (prior?.api_key_cipher) {
      try { keyPlain = vault.open(scopeFor(workspaceId, id), prior.api_key_cipher); }
      catch { throw invalid('原密钥已失效，请重新填写 API Key'); }
    }

    if (!keyPlain && (protocol === searchProtocol || !parsed.loopback)) {
      throw invalid('远程 HTTPS 接口必须填写 API Key（仅本机 Ollama 等回环地址可留空）');
    }

    if (protocol !== searchProtocol) {
      try {
        createModelAdapter({
          id, protocol, model: cleanModel, baseUrl: cleanUrl,
          streamText: effectiveStream, apiKeyHeader: apiKeyHeader || undefined,
          ...(isText ? { contextChars } : {}),
          ...chatOptions,
        }, { key: keyPlain, workspaceId, runtime: true });
      } catch (error) {
        throw invalid(error.message || '模型参数校验未通过');
      }
    }

    const saved = await row(db, `INSERT INTO workspace_model_configs
      (workspace_id, id, protocol, model, base_url, api_key_cipher, key_hint, stream_text, api_key_header, enabled, updated_at,
        tool_calls, vision, reasoning, reasoning_flag, context_chars)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now(), $11, $12, $13, $14, coalesce($15, ${defaultChatContextChars}))
      ON CONFLICT (workspace_id, id) DO UPDATE SET
        protocol = EXCLUDED.protocol, model = EXCLUDED.model, base_url = EXCLUDED.base_url,
        api_key_cipher = EXCLUDED.api_key_cipher, key_hint = EXCLUDED.key_hint,
        stream_text = EXCLUDED.stream_text, api_key_header = EXCLUDED.api_key_header,
        tool_calls = EXCLUDED.tool_calls, vision = EXCLUDED.vision, reasoning = EXCLUDED.reasoning, reasoning_flag = EXCLUDED.reasoning_flag,
        context_chars = coalesce($15, workspace_model_configs.context_chars),
        enabled = EXCLUDED.enabled, updated_at = now()
      RETURNING ${configColumns}`,
    [workspaceId, id, protocol, cleanModel, cleanUrl, keyCipher, keyHint, effectiveStream, apiKeyHeader || null, enabled,
      chatOptions.toolCalls ?? null, chatOptions.vision ?? false, chatOptions.reasoning ?? 'off', chatOptions.reasoningFlag ?? null,
      request.body.contextChars ?? null]);

    applyRuntimeRow(providers, webSearchRegistry, vault, saved);
    return {
      item: formatRecord(saved),
      readiness: computeReadiness(providers, webSearchRegistry, workspaceId),
    };
  });

  route(app, 'DELETE', root + '/:id', {
    ...options,
    summary: 'Delete a saved workspace model API configuration and unload it immediately',
    params: object({ id: modelIdSchema }),
  }, async (request, reply) => {
    const { workspaceId } = request.context;
    const { id } = request.params;
    const removed = await row(db, `DELETE FROM workspace_model_configs
      WHERE workspace_id = $1 AND id = $2 RETURNING protocol`, [workspaceId, id]);
    if (!removed) throw notFound('Model configuration');
    if (removed.protocol === searchProtocol) {
      webSearchRegistry?.set(workspaceId, null);
    } else {
      const existing = providers.get('model:' + id);
      if (existing?.runtimeWorkspaceId === workspaceId.toLowerCase()) providers.delete('model:' + id);
    }
    reply.code(204).send();
  });

  route(app, 'POST', root + '/:id/test', {
    ...options,
    accountRateLimit: 20,
    summary: 'Test connectivity and credentials for a saved workspace model configuration',
    params: object({ id: modelIdSchema }),
  }, async request => {
    const { workspaceId } = request.context;
    const { id } = request.params;
    const record = await row(db, `SELECT workspace_id, id, protocol, model, base_url, api_key_cipher, key_hint,
      stream_text, api_key_header, enabled FROM workspace_model_configs WHERE workspace_id = $1 AND id = $2`, [workspaceId, id]);
    if (!record) throw notFound('Model configuration');
    let key = '';
    if (record.api_key_cipher) {
      try { key = vault.open(scopeFor(workspaceId, id), record.api_key_cipher); }
      catch { throw new ApiError(409, 'MODEL_KEY_UNREADABLE', '本地加密密钥已变更，请重新输入并保存 API Key'); }
    }
    try {
      return await probeConfig(record, key);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof ProviderError) {
        return {
          ok: false,
          code: error.code,
          message: error.code === 'PROVIDER_REJECTED'
            ? '上游接口拒绝请求，请核对 API Key、模型名称与余额权限'
            : error.code === 'PROVIDER_UNREACHABLE'
              ? '无法连接该 API 地址，请检查网络、代理或 Base URL 拼写'
              : '上游返回异常（' + error.code + '）',
        };
      }
      return { ok: false, code: 'PROBE_FAILED', message: error.message || '连通性测试失败' };
    }
  });
}
