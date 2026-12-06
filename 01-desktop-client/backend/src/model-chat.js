import { isDeepStrictEqual } from 'node:util';
import { ApiError, integer, invalid } from './http.js';
import { ProviderError } from './model-http.js';

export const agentProtocols = new Set(['chat-completions', 'responses', 'anthropic-messages']);
export const defaultChatContextChars = 24000;
export const chatContextCharsSchema = integer(4000, 48000);
export const reasoningModes = ['off', 'native', 'chat-completions-flag'];
export const reasoningFlagPattern = '^[a-z][a-z0-9_]{0,47}$';
const reasoningFlag = new RegExp(reasoningFlagPattern);
const requestFields = new Set(['model', 'messages', 'input', 'tools', 'stream', 'store', 'max_tokens',
  'tool_choice', 'temperature', 'top_p', 'stop', 'user', 'n', 'response_format', 'parallel_tool_calls',
  'reasoning_effort', 'constructor', 'prototype']);
const toolName = /^[a-z_]{1,48}$/;

export function modelChatOptions(protocol, entry) {
  const supported = agentProtocols.has(protocol);
  for (const key of ['toolCalls', 'vision']) {
    if (entry[key] !== undefined && typeof entry[key] !== 'boolean') throw new Error(key + ' must be a boolean');
  }
  const { toolCalls = supported, vision = false, reasoning = 'off' } = entry;
  if (!reasoningModes.includes(reasoning)) throw new Error('Unknown reasoning mode');
  if (!supported && (toolCalls || vision || reasoning !== 'off')) throw new Error('Unsupported chat model options for this protocol');
  const flag = entry.reasoningFlag;
  if (reasoning === 'chat-completions-flag') {
    if (protocol !== 'chat-completions' || typeof flag !== 'string' || !reasoningFlag.test(flag) || requestFields.has(flag)) {
      throw new Error('Specify a valid Chat Completions reasoning request field');
    }
  } else if (flag !== undefined) throw new Error('A reasoning request field requires the Chat Completions flag mode');
  return { toolCalls, vision, reasoning, ...(flag ? { reasoningFlag: flag } : {}) };
}

export function chatText(content) {
  return typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
}

export function chatImages(messages) {
  return messages.flatMap(message => Array.isArray(message.content)
    ? message.content.filter(part => part.type === 'image').map(part => part.assetId)
    : []);
}

export function parseToolArguments(value) {
  if (typeof value !== 'string' || value.includes('\u0000')) {
    throw new ProviderError('INVALID_PROVIDER_RESULT');
  }
  if (Buffer.byteLength(value) > 64000) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
  let parsed;
  try { parsed = JSON.parse(value); } catch { throw new ProviderError('INVALID_PROVIDER_RESULT'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ProviderError('INVALID_PROVIDER_RESULT');
  return parsed;
}

export function validatedToolCalls(calls) {
  if (calls.length > 16) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
  const ids = new Set();
  for (const { id, name, arguments: args } of calls) {
    if (typeof id !== 'string' || !id.trim() || id.length > 200 || id.includes('\u0000') || ids.has(id) ||
        typeof name !== 'string' || !toolName.test(name)) throw new ProviderError('INVALID_PROVIDER_RESULT');
    parseToolArguments(args);
    ids.add(id);
  }
  return calls;
}

export function verifyChatCapabilities(info, params) {
  if (chatImages(params.messages).length && info?.vision !== true) {
    throw new ApiError(400, 'MODEL_VISION_UNAVAILABLE', 'The selected model does not accept images');
  }
  const supportsTools = info?.toolCalls ?? agentProtocols.has(info?.protocol);
  if (!supportsTools && (params.tools?.length || params.messages.some(message => message.role === 'tool' || message.toolCalls?.length))) {
    throw new ApiError(400, 'MODEL_TOOLS_UNAVAILABLE', 'The selected model does not support tool calls');
  }
}

export function validateChatConversation({ messages, tools = [] }) {
  const start = messages[0].role === 'system' ? 1 : 0;
  if (messages[start]?.role !== 'user' || !['user', 'tool'].includes(messages.at(-1).role) ||
      messages.slice(start).some(message => message.role === 'system')) {
    throw invalid('Use an optional initial system message followed by a conversation starting with the user and ending with the user or tool results');
  }
  if (new Set(tools.map(tool => tool.name)).size !== tools.length) throw invalid('Tool names must be unique');
  if (chatImages(messages).length > 12) throw invalid('Select at most 12 chat images');
  const pending = new Map();
  for (const message of messages) {
    if (message.role === 'tool') {
      if (pending.get(message.toolCallId) !== message.name) throw invalid('A tool result must match a preceding assistant tool call');
      pending.delete(message.toolCallId);
      continue;
    }
    if (pending.size) throw invalid('Provide all results after assistant tool calls');
    if (Array.isArray(message.content) && Array.from(chatText(message.content)).length > 8000) {
      throw invalid('Combined chat message text exceeds 8000 characters');
    }
    if (message.role === 'assistant' && !message.content && !message.toolCalls?.length) throw invalid('Assistant message is empty');
    if (message.toolCalls?.length) {
      try { validatedToolCalls(message.toolCalls); } catch { throw invalid('Assistant tool calls must have unique IDs and JSON object arguments'); }
      for (const call of message.toolCalls) pending.set(call.id, call.name);
    }
    if(message.responseItems){
      const calls=message.responseItems.filter(item=>item.type==='function_call').map(({call_id:id,name,arguments:args})=>({id,name,arguments:args}));
      const text=message.responseItems.filter(item=>item.role==='assistant').map(item=>item.content).join('\n');
      if(!calls.length || !isDeepStrictEqual(calls,message.toolCalls) || text.slice(0,8000)!==message.content)
        throw invalid('Responses carryover must match assistant text and tool calls');
    }
    const blocks = message.reasoningBlocks ?? [];
    const uses = blocks.filter(block => block.type === 'tool_use');
    if (uses.length) {
      const normalized = message.toolCalls?.map(({ id, name, arguments: args }) => ({ id, name, input: parseToolArguments(args) }));
      const originals = uses.map(({ id, name, input }) => ({ id, name, input }));
      const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n');
      if (!isDeepStrictEqual(normalized, originals) || (text !== message.content && text.slice(0, 8000) !== message.content)) {
        throw invalid('Assistant carryover blocks must match the original tool calls and text');
      }
    }
  }
  if (pending.size) throw invalid('Provide all results after assistant tool calls');
}
