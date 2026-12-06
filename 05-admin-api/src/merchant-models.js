import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { modelAlias } from './catalog.js';
import { row, rows } from './db.js';
import { ApiError, array, bool, choice, invalid, object, route, text } from './http.js';
import { audit } from './merchant-audit.js';
import { lockModelAliases } from './merchant-model-locks.js';
import { supportsTextStream } from './model-stream.js';
import { createMerchantModelAdapter, protocols, supportsModelCheck } from './models.js';

const kindLabels = { text:'文本对话', image:'图像生成', video:'视频生成', embedding:'向量嵌入',
  rerank:'文本重排', transcription:'语音转写', speech:'语音合成' };
const protocolLabels = {
  'chat-completions':'OpenAI Chat Completions', responses:'OpenAI Responses', 'anthropic-messages':'Anthropic Messages',
  'gemini-content':'Gemini Generate Content', 'cohere-chat':'Cohere Chat', 'ollama-chat':'Ollama Chat',
  'openai-images':'OpenAI Images', 'gemini-image':'Gemini 图像', 'qwen-image':'千问图像', 'seedream-image':'火山 Seedream',
  'minimax-h3-image':'MiniMax H3 图像', 'wan3-video':'万相 3.0', 'minimax-h3-video':'MiniMax H3 视频',
  'kling-video':'可灵视频', 'runway-video':'Runway 视频', 'ark-video':'火山方舟视频', 'wan-video':'万相文生视频',
  'wan-frames':'万相首尾帧视频', 'minimax-video':'MiniMax 视频', 'openai-embeddings':'OpenAI Embeddings',
  'cohere-rerank':'Cohere Rerank', 'openai-transcription':'OpenAI Transcriptions', 'openai-speech':'OpenAI Speech',
};
const columns = 'id,name,protocol,model,base_url AS "baseUrl",stream_text AS "streamText",check_models AS "checkModels",sealed_key AS "sealedKey"';
const safeFields = object({ id:modelAlias, name:text(120), model:text(256), protocol:text(64), source:choice('merchant') });
const protocolOption = object({ id:text(64), label:text(100), streamText:bool, checkModels:bool });
const kindOption = object({ id:text(64), label:text(100), protocols:array(protocolOption, 100) });
const options = { manager:true, enterprise:true, tags:['Merchant models'] };
const conflict = () => new ApiError(409, 'MODEL_ALIAS_CONFLICT', '此模型标识已被占用，请换一个标识。');
const unavailable = () => new ApiError(503, 'MODEL_CONFIGURATION_UNAVAILABLE', '模型密钥无法读取，请联系部署管理员检查加密配置。');

function masterKey() {
  const value = process.env.FAI_MERCHANT_MODEL_KEY;
  if (value?.length !== 44) return null;
  const bytes = Buffer.from(value, 'base64');
  return bytes.length === 32 && bytes.toString('base64') === value ? bytes : null;
}

// Bind the endpoint as well as the workspace and alias so a database change cannot redirect a credential.
function scope(workspace, { id, protocol, model, baseUrl }) {
  return Buffer.from(JSON.stringify(['merchant-model', 1, workspace.toLowerCase(), id, protocol, model, baseUrl]));
}

function seal(key, context, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(context);
  return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

export function replaceSealedCredential(workspace, model, apiKey) {
  const key = masterKey();
  const context = scope(workspace,model);
  // Verify the existing envelope and bound endpoint before trusting the active master key.
  unseal(key,context,model.sealedKey);
  return seal(key,context,apiKey);
}

function unseal(key, context, value) {
  if (!key) throw unavailable();
  try {
    const bytes = Buffer.from(value, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength:16 });
    cipher.setAAD(context);
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8');
  } catch { throw unavailable(); }
}

function protocolCatalog() {
  return Object.entries(kindLabels).map(([kind, label]) => ({ id:kind, label,
    protocols:Object.entries(protocols).filter(([, type]) => type === kind).map(([id]) => ({
      id, label:protocolLabels[id] ?? id, streamText:supportsTextStream(id), checkModels:supportsModelCheck(id),
    })),
  }));
}

function summary({ id, name, model, protocol }) {
  return { id, name, model, protocol, source:'merchant' };
}

export async function withMerchantModels(db, workspace, providers, unavailableItems) {
  const combined = new Map(providers);
  const records = await rows(db, 'SELECT ' + columns + ' FROM merchant_models WHERE workspace_id=$1 ORDER BY id', [workspace]);
  const key = masterKey();
  for (const record of records) {
    const alias = 'model:' + record.id;
    let configurationError;
    if (providers.has(alias)) {
      // A later deployment must never redirect already queued jobs from either model.
      combined.delete(alias);
      configurationError = 'MODEL_ALIAS_CONFLICT';
    } else {
      try {
        const secret = unseal(key, scope(workspace, record), record.sealedKey);
        const adapter = createMerchantModelAdapter(record, secret);
        Object.assign(adapter.info, summary(record));
        adapter.signature = createHash('sha256').update(JSON.stringify([adapter.signature, workspace.toLowerCase(), record.sealedKey])).digest('hex');
        combined.set(alias, adapter);
      } catch { configurationError = 'MODEL_CONFIGURATION_UNAVAILABLE'; }
    }
    if (configurationError) unavailableItems?.push({ ...summary(record), kind:'model', modelKind:protocols[record.protocol],
      capabilities:[], configurationError });
  }
  return combined;
}

export function registerMerchantModels(app, db, providers) {
  const endpoint = '/v1/merchant/models';
  route(app, 'GET', endpoint + '/options', { ...options, summary:'List supported merchant model protocols',
    response:{ 200:object({ kinds:array(kindOption, 100), ready:bool }) } },
  async () => ({ kinds:protocolCatalog(), ready:Boolean(masterKey()) }));
  route(app, 'POST', endpoint, { ...options, summary:'Register a model in this workspace',
    body:object({ id:modelAlias, name:text(120), protocol:choice(...Object.keys(protocols)), model:text(256),
      baseUrl:text(2048), apiKey:{ ...text(8192), pattern:'^[!-~]+$', writeOnly:true }, streamText:bool, checkModels:bool },
    ['id', 'name', 'protocol', 'model', 'baseUrl', 'apiKey']),
    response:{ 200:safeFields, 201:safeFields },
  }, async (request, reply) => {
    if (request.context.role !== 'owner') throw new ApiError(403, 'FORBIDDEN', '仅工作区所有者可添加模型。');
    const key = masterKey();
    if (!key) throw unavailable();
    const { workspaceId } = request.context;
    const { id, protocol, streamText = false, checkModels = false, apiKey } = request.body;
    const definition = { id, protocol, streamText, checkModels, name:request.body.name.trim(),
      model:request.body.model.trim(), baseUrl:request.body.baseUrl.trim() };
    if (!definition.name || !definition.model) throw invalid('请填写显示名称和供应商模型 ID。');
    if (streamText && !supportsTextStream(protocol)) throw invalid('此协议不支持流式文本。');
    if (checkModels && !supportsModelCheck(protocol)) throw invalid('此协议不支持模型列表探测。');
    try { createMerchantModelAdapter(definition, apiKey); }
    catch { throw invalid('请检查模型服务地址及协议设置。公网模型服务需要 HTTPS 地址。'); }
    const created = await db.transaction(async tx => {
      await lockModelAliases(tx,workspaceId,[id]);
      if (providers.has('model:' + id)) throw conflict();
      const sealed = seal(key, scope(workspaceId, definition), apiKey);
      const added = await row(tx, `INSERT INTO merchant_models(workspace_id,id,name,protocol,model,base_url,stream_text,check_models,sealed_key)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
      [workspaceId, id, definition.name, protocol, definition.model, definition.baseUrl, streamText, checkModels, sealed]);
      if (!added) {
        const existing = await row(tx, 'SELECT ' + columns + ' FROM merchant_models WHERE workspace_id=$1 AND id=$2', [workspaceId, id]);
        if (Object.keys(definition).some(field => definition[field] !== existing[field]) ||
          unseal(key, scope(workspaceId, existing), existing.sealedKey) !== apiKey) throw conflict();
        return false;
      }
      const state = await row(tx, `INSERT INTO merchant_connections(workspace_id,kind,connector_id)
        VALUES($1,'model',$2) ON CONFLICT DO NOTHING RETURNING connector_id`, [workspaceId, id]);
      if (!state) throw conflict();
      await audit(tx, request, 'workspace', 'model.created', 'model:' + id, { protocol });
      return true;
    });
    return reply.code(created ? 201 : 200).send(summary(definition));
  });
}
