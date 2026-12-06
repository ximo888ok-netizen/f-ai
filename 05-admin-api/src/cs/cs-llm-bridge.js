import { catalog } from '../catalog.js';
import { matchingProviders } from '../providers.js';
import { ApiError } from '../http.js';

const CHAT_CAPABILITY = catalog.get('model.chat');
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/**
 * Strips leaked `<think>...</think>` or pseudo `<tool_call>...</tool_call>` blocks from model text.
 */
export function sanitizeModelReply(text) {
  if (typeof text !== 'string' || !text.trim()) return '';
  return text
    .replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '')
    .replace(/<thinking\b[^>]*>[\s\S]*?<\/thinking>/gi, '')
    .replace(/<tool_call\b[^>]*>[\s\S]*?<\/tool_call>/gi, '')
    .replace(/\u0000/g, '')
    .trim();
}

export function resolveCsChatProvider(providers, workspaceId, preferredModelId) {
  if (!providers) return null;
  const scoped = workspaceId?.toLowerCase();
  const matches = matchingProviders(providers, CHAT_CAPABILITY).filter(id => {
    const owner = providers.get(id)?.info?.workspaceId;
    return !owner || !scoped || owner.toLowerCase() === scoped;
  });
  if (!matches.length) return null;
  if (preferredModelId && matches.includes(`model:${preferredModelId}`)) {
    const id = `model:${preferredModelId}`;
    return { id, provider: providers.get(id) };
  }
  const preferred = matches.find(id => providers.get(id)?.info?.preferred) ?? matches[0];
  return { id: preferred, provider: providers.get(preferred) };
}

async function fetchImagePart(url, fetchImpl) {
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol)) return null;
    const res = await fetchImpl(parsed.href, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_TYPES.has(mime)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > MAX_IMAGE_BYTES) return null;
    return { type: 'image', mediaType: mime, dataBase64: buf.toString('base64') };
  } catch {
    return null;
  }
}

export async function invokeCsChat(providers, {
  workspaceId, modelId, messages, tools = [], imageUrls = [], fetchImpl = globalThis.fetch,
}) {
  const resolved = resolveCsChatProvider(providers, workspaceId, modelId);
  if (!resolved) {
    throw new ApiError(503, 'CS_MODEL_UNAVAILABLE', '当前工作区未配置可用的对话模型，请先在设置中配置模型');
  }
  const { id, provider } = resolved;
  const supportsTools = provider.info?.toolCalls ?? true;
  const preparedMessages = messages.map(m => ({ ...m }));

  if (imageUrls.length && provider.info?.vision === true) {
    const parts = (await Promise.all(imageUrls.slice(0, 3).map(u => fetchImagePart(u, fetchImpl)))).filter(Boolean);
    if (parts.length) {
      const idx = preparedMessages.findLastIndex(m => m.role === 'user');
      if (idx >= 0) {
        const text = typeof preparedMessages[idx].content === 'string' ? preparedMessages[idx].content : '';
        preparedMessages[idx] = {
          ...preparedMessages[idx],
          content: [...(text ? [{ type: 'text', text }] : []), ...parts],
        };
      }
    }
  }

  const parameters = {
    messages: preparedMessages,
    ...(tools.length && supportsTools ? { tools } : {}),
  };
  const result = await provider.run({ id: `cs-${Date.now()}` }, {
    capabilityId: CHAT_CAPABILITY.id,
    mode: 'chat',
    parameters,
    assets: [],
  });
  return {
    text: typeof result?.text === 'string' ? result.text : '',
    toolCalls: Array.isArray(result?.toolCalls) ? result.toolCalls : [],
    modelName: provider.info?.model || provider.info?.name || id,
    ...(result?.reasoningBlocks ? { reasoningBlocks: result.reasoningBlocks } : {}),
    ...(result?.responseItems ? { responseItems: result.responseItems } : {}),
  };
}
