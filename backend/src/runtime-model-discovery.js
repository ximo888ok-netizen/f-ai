import { ApiError, invalid } from './http.js';
import { modelBaseUrl, requestUpstream } from './model-http.js';

const dashHost = host => /^dashscope(?:-intl|-us)?\.aliyuncs\.com$/.test(host) ||
  /^[a-z0-9-]+\.(?:cn-beijing|cn-hongkong|ap-southeast-1|ap-northeast-1|eu-central-1|us-east-1)\.maas\.aliyuncs\.com$/.test(host);
const arkHost = host => /^ark(?:\.[a-z0-9-]+)?\.volces\.com$/.test(host);
const modelName = /^[a-z0-9][a-z0-9_.:/-]{0,255}$/i;

export const cleanCatalogUrl = value => {
  try {
    const { base } = modelBaseUrl(value.trim());
    base.pathname = base.pathname.replace(/(?:chat\/completions|models)\/$/, '');
    return base;
  } catch {
    throw invalid('请输入供应商的 HTTPS API 根地址。本机服务可用回环 HTTP 地址。');
  }
};

async function readCatalog(url, headers) {
  let status;
  try {
    return await requestUpstream(url, {
      headers, repeatable: true, timeout: 8500, maxBytes: 5 * 1024 * 1024,
      fetcher: async (target, options) => {
        const response = await fetch(target, options);
        status = response.status;
        return response;
      },
    });
  } catch {
    if (status === 401 || status === 403) {
      throw new ApiError(409, 'MODEL_CATALOG_AUTH', '供应商拒绝了目录查询，请检查密钥、账号权限和接口地域。');
    }
    if (status === 404 || status === 405) {
      throw new ApiError(409, 'MODEL_CATALOG_UNSUPPORTED', '供应商未提供可用的模型列表。可使用手动配置。');
    }
    if (status === 429) {
      throw new ApiError(429, 'MODEL_CATALOG_THROTTLED', '供应商限制了查询频率，请稍后再次获取。');
    }
    throw new ApiError(502, 'MODEL_CATALOG_UNAVAILABLE', '读取供应商模型目录失败，请检查网络和 API 地址。');
  }
}

const invalidList = () => new ApiError(502, 'MODEL_CATALOG_FORMAT', '供应商的模型列表格式无法识别。');

async function dashCatalog(base, headers) {
  const url = new URL('/api/v1/models', base);
  const models = [];
  for (let page = 1; page <= 8; page++) {
    url.search = new URLSearchParams({ page_no: String(page), page_size: '100' });
    const response = await readCatalog(url, headers);
    if (Array.isArray(response?.data) && page === 1) return response.data;
    const output = response?.output;
    if (!Array.isArray(output?.models) || response.success === false) throw invalidList();
    models.push(...output.models);
    if (Number.isFinite(output.total) ? models.length >= output.total : !output.models.length || output.models.length < 100) return models;
    if (!output.models.length) throw invalidList();
  }
  throw new ApiError(502, 'MODEL_CATALOG_INCOMPLETE', '目录条目超出本次读取上限，现有配置保持原样。');
}

function candidate(entry, base, sourceProtocol) {
  const model = (entry?.model ?? entry?.id ?? entry?.name)?.replace?.(/^models\//, '');
  if (typeof model !== 'string' || !modelName.test(model)) return null;
  const id = model.toLowerCase().split('/').at(-1);
  const tags = Array.isArray(entry.capabilities) ? entry.capabilities : [];
  const outputs = Array.isArray(entry.inference_metadata?.response_modality) ? entry.inference_metadata.response_modality : [];
  const metadataKind = String(entry.kind ?? entry.type ?? '').toLowerCase();
  let protocol;
  let path = base.href;
  if (dashHost(base.hostname) && /^(?:qwen-image-3\.0)(?:-pro)?$/.test(id)) {
    protocol = 'qwen-image';
    path = new URL('/compatible-mode/v1/', base).href;
  } else if (dashHost(base.hostname) && /^wan3\.0-video(?:-prime)?$/.test(id)) {
    protocol = 'wan3-video';
    path = new URL('/api/v1/', base).href;
  } else if (dashHost(base.hostname) && /^wan\d.*-t2v(?:-|$)/.test(id)) {
    protocol = 'wan-video';
    path = new URL('/api/v1/', base).href;
  } else if (arkHost(base.hostname) && /^doubao-seedream-/.test(id)) {
    protocol = 'seedream-image';
  } else if (arkHost(base.hostname) && /^doubao-seedance-/.test(id)) {
    protocol = 'ark-video';
  } else if (base.hostname === 'generativelanguage.googleapis.com' && /^gemini-.*-image(?:-|$)/.test(id)) {
    protocol = 'gemini-image';
  } else if (!dashHost(base.hostname) && /^(?:gpt-image-|chatgpt-image-|dall-e-)/.test(id)) {
    protocol = 'openai-images';
  } else if (tags.includes('IG') || tags.includes('VG') || outputs.includes('Image') || outputs.includes('Video') ||
    /^(?:image|video)$/.test(metadataKind) || /(?:image|wan\d|seedream|seedance|veo|sora|embed|rerank|audio|whisper|tts|asr|live|realtime|moderation)/i.test(id)) {
    return null;
  } else if (base.hostname === 'generativelanguage.googleapis.com' && /^gemini-/.test(id)) {
    if (!entry.supportedGenerationMethods?.includes('generateContent')) return null;
    protocol = 'gemini-content';
  } else if (sourceProtocol === 'ollama-chat') {
    protocol = 'ollama-chat';
  } else if (base.hostname === 'api.anthropic.com' && /^claude-/.test(id)) {
    protocol = 'anthropic-messages';
  } else if (tags.includes('TG') || outputs.includes('Text') || metadataKind === 'text' ||
    /^(?:qwen|deepseek|kimi|glm|gpt-|chatgpt-|o[1-9]|doubao|claude|gemini|llama|mistral|minimax|gro[kq])/.test(id)) {
    protocol = ['responses', 'chat-completions'].includes(sourceProtocol) ? sourceProtocol : 'chat-completions';
    if (dashHost(base.hostname)) {
      protocol = 'chat-completions';
      path = new URL('/compatible-mode/v1/', base).href;
    }
  }
  return protocol ? { protocol, model, baseUrl: path } : null;
}

export async function discoverRuntimeModels(base, key, sourceProtocol, keyHeader) {
  const host = base.hostname;
  const headers = !key ? {} : host === 'generativelanguage.googleapis.com'
    ? { 'x-goog-api-key': key }
    : host === 'api.anthropic.com' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
    : keyHeader === 'api-key' ? { 'api-key': key } : { authorization: 'Bearer ' + key };
  const nativeDash = dashHost(host);
  let records;
  try {
    if (nativeDash) records = await dashCatalog(base, headers);
  } catch (error) {
    if (error.code !== 'MODEL_CATALOG_UNSUPPORTED' && error.code !== 'MODEL_CATALOG_FORMAT') throw error;
  }
  if (!records) {
    const url = new URL(sourceProtocol === 'ollama-chat' ? 'tags' : 'models', base);
    if (host === 'generativelanguage.googleapis.com') url.searchParams.set('pageSize', '100');
    records = [];
    for (let page = 1; page <= 8; page++) {
      const response = await readCatalog(url, headers);
      const items = response?.data ?? response?.models;
      if (!Array.isArray(items)) throw invalidList();
      records.push(...items);
      if (typeof response.nextPageToken === 'string' && response.nextPageToken) {
        url.searchParams.set('pageToken', response.nextPageToken);
      } else if (host === 'api.anthropic.com' && response.has_more && response.last_id) {
        url.searchParams.set('after_id', response.last_id);
      } else break;
      if (page === 8) throw new ApiError(502, 'MODEL_CATALOG_INCOMPLETE', '目录分页未读取完成。');
    }
  }
  const unique = new Map();
  let unsupported = 0;
  for (const record of records) {
    const definition = candidate(record, base, sourceProtocol);
    if (definition && (!keyHeader || definition.protocol === 'chat-completions')) {
      unique.set(definition.protocol + ':' + definition.model, definition);
    } else unsupported++;
  }
  return { definitions: [...unique.values()], count: records.length, unsupported };
}
