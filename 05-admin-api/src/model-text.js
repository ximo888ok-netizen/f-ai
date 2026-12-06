import { ProviderError } from './model-http.js';
import { chatText, parseToolArguments, validatedToolCalls } from './model-chat.js';

const instructions = {
  'copywriting.generate': '为商品编写电商文案。',
  'copywriting.platform-adaptation': '根据指定平台改写商品文案。',
  'copywriting.translate': '用目标语言改写商品文案，保留商品属性。',
  'copywriting.selling-points': '根据提供的商品事实提炼卖点和对比话术。',
};

export const textCapabilities = Object.keys(instructions);

export function textPrompt(payload) {
  if (payload.capabilityId === 'model.chat') return JSON.stringify(payload.parameters.messages);
  const {templateVersion=1,...parameters}=payload.parameters;
  const introduction=instructions[payload.capabilityId];
  if (templateVersion===1) return introduction+'遵循输入中的平台、语言、文案类型和修订要求。仅使用给定商品事实。\n'+JSON.stringify(parameters);
  if (templateVersion!==2) throw new ProviderError('COPY_TEMPLATE_UNAVAILABLE');
  const comparison=payload.capabilityId==='copywriting.selling-points'
    ? '提炼三条商品卖点。有竞品事实时，根据双方已给事实写一段对比话术，缺少依据时说明所缺信息。' : '';
  return introduction+comparison+'language 指定输出语言，inputLanguage 指定原文语言。遵循平台、所选文案栏目和修订要求，保留给定商品属性。\n'+JSON.stringify(parameters);
}

const imageUrl = part => `data:${part.mediaType};base64,${part.dataBase64}`;
const textPart = text => ({ type: 'text', text });

function splitSystemMessages(messages) {
  const firstTurn = messages.findIndex(message => message.role !== 'system');
  if (firstTurn <= 0) return { turns: messages };
  return {
    instruction: messages.slice(0, firstTurn).map(message => chatText(message.content)).join('\n\n'),
    turns: messages.slice(firstTurn),
  };
}

function completionMessage({ role, content, toolCallId, toolCalls }) {
  if (role === 'tool') return { role, tool_call_id: toolCallId, content };
  if (role === 'assistant' && toolCalls?.length) {
    return { role, content: content || null,
      tool_calls: toolCalls.map(({ id, name, arguments: args }) => ({ id, type: 'function', function: { name, arguments: args } })) };
  }
  if (!Array.isArray(content) || role === 'system') return { role, content: chatText(content) };
  return { role, content: content.map(part => part.type === 'image'
    ? { type: 'image_url', image_url: { url: imageUrl(part) } } : part) };
}

function responsesMessages(messages) {
  return messages.flatMap(({ role, content, toolCallId, toolCalls, responseItems }) => {
    if (role === 'tool') return [{ type: 'function_call_output', call_id: toolCallId, output: content }];
    if (role === 'assistant' && toolCalls?.length) {
      if(responseItems?.length)return responseItems;
      return [
        ...(content ? [{ role, content }] : []),
        ...toolCalls.map(({ id, name, arguments: args }) => ({ type: 'function_call', call_id: id, name, arguments: args })),
      ];
    }
    if (!Array.isArray(content) || role === 'system') return [{ role, content: chatText(content) }];
    return [{ role, content: content.map(part => part.type === 'image'
      ? { type: 'input_image', image_url: imageUrl(part), detail: 'auto' }
      : { type: 'input_text', text: part.text }) }];
  });
}

function anthropicTurns(messages, activeThinking) {
  const turns = [];
  for (const { role, content, toolCallId, toolCalls, reasoningBlocks } of messages) {
    if (role === 'tool') {
      const result = { type: 'tool_result', tool_use_id: toolCallId, content };
      if (turns.at(-1)?.content?.[0]?.type === 'tool_result') turns.at(-1).content.push(result);
      else turns.push({ role: 'user', content: [result] });
      continue;
    }
    if (role === 'assistant' && toolCalls?.length) {
      const blocks = toolCalls.map(({ id, name, arguments: args }) => ({ type: 'tool_use', id, name, input: parseToolArguments(args) }));
      if (activeThinking && reasoningBlocks?.length) {
        turns.push({ role, content: reasoningBlocks.some(block => block.type === 'tool_use')
          ? reasoningBlocks : [...reasoningBlocks, ...(content ? [textPart(content)] : []), ...blocks] });
      } else turns.push({ role, content: [...(content ? [textPart(content)] : []), ...blocks] });
      continue;
    }
    turns.push({ role, content: Array.isArray(content) ? content.map(part => part.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: part.mediaType, data: part.dataBase64 } }
      : part) : content });
  }
  return turns;
}

function anthropicThinking(model) {
  const adaptive = /(?:opus|sonnet)-4-[678]|(?:opus|sonnet|haiku|fable|mythos)-5(?:-|$)|mythos-preview/i.test(model);
  return adaptive ? { type: 'adaptive', display: 'summarized' } : { type: 'enabled', budget_tokens: 4096 };
}

export function textRequest({ protocol, model, reasoning: mode, reasoningFlag, deepseek }, messages, options = {}) {
  const tools = options.tools?.length ? options.tools : undefined;
  const activeThinking = options.reasoning === 'auto' && mode === 'native';
  switch (protocol) {
    case 'chat-completions': {
      const body = { model, messages: messages.map(completionMessage) };
      if (tools) body.tools = tools.map(tool => ({ type: 'function', function: tool }));
      // DeepSeek thinking with tools requires an entire provider-specific reasoning history.
      if (deepseek && (tools || mode === 'native')) body.thinking = { type: activeThinking && !tools ? 'enabled' : 'disabled' };
      else if (options.reasoning === 'auto' && mode === 'chat-completions-flag') body[reasoningFlag] = true;
      else if (activeThinking) body.reasoning_effort = 'medium';
      return ['chat/completions', body];
    }
    case 'responses':
      return ['responses', { model, input: responsesMessages(messages), store: false,
        ...(tools || activeThinking ? { include: ['reasoning.encrypted_content'] } : {}),
        ...(tools ? { tools: tools.map(tool => ({ type: 'function', ...tool, strict: false })) } : {}),
        ...(activeThinking ? { reasoning: { effort: 'medium', summary: 'auto' } } : {}),
      }];
    case 'anthropic-messages': {
      const { instruction, turns } = splitSystemMessages(messages);
      return ['messages', { model, max_tokens: activeThinking ? 8192 : 2048,
        messages: anthropicTurns(turns, activeThinking), system: instruction,
        ...(tools ? { tools: tools.map(({ name, description, parameters }) => ({ name, description, input_schema: parameters })) } : {}),
        ...(activeThinking ? { thinking: anthropicThinking(model) } : {}),
      }];
    }
    default: throw new ProviderError('CAPABILITY_UNAVAILABLE');
  }
}

export function responsesText(response, displayReasoning) {
  if (response?.incomplete_details?.reason === 'content_filter') throw new ProviderError('MODEL_CONTENT_BLOCKED');
  if (response?.status !== 'completed') throw new ProviderError('MODEL_RESPONSE_INCOMPLETE');
  if (!Array.isArray(response.output)) throw new ProviderError('INVALID_PROVIDER_RESULT');
  const parts = response.output.filter(item => item?.type === 'message' && item.role === 'assistant')
    .flatMap(item => Array.isArray(item.content) ? item.content : []);
  if (parts.some(part => part?.type === 'refusal')) throw new ProviderError('MODEL_CONTENT_BLOCKED');
  const text = parts.filter(part => part?.type === 'output_text').map(part => part.text);
  if (text.some(part => typeof part !== 'string')) throw new ProviderError('INVALID_PROVIDER_RESULT');
  const toolCalls = response.output.filter(item => item?.type === 'function_call')
    .map(({ call_id: id, name, arguments: args }) => ({ id, name, arguments: args }));
  const reasoning = displayReasoning ? response.output.filter(item => item?.type === 'reasoning')
    .flatMap(item => Array.isArray(item.summary) ? item.summary : []).filter(part => part?.type === 'summary_text')
    .map(part => part.text).join('\n') : '';
  const responseItems=toolCalls.length && response.output.some(item=>item?.type==='reasoning')
    ? response.output.flatMap(item=>{
      if(item.type==='reasoning' || item.type==='function_call')return [item];
      if(item.type==='message' && item.role==='assistant')return [{role:'assistant',content:item.content.filter(p=>p.type==='output_text').map(p=>p.text).join('\n')}];
      return [];
    }) : undefined;
  return { text: text.join('\n'), toolCalls, reasoning, ...(responseItems?{responseItems}:{}) };
}

export function completionReasoning(message) {
  return message?.reasoning_content ?? message?.reasoning ?? '';
}

export function anthropicText(blocks, displayReasoning) {
  if (!Array.isArray(blocks) || blocks.some(block => !block || typeof block.type !== 'string')) {
    throw new ProviderError('INVALID_PROVIDER_RESULT');
  }
  const strings = blocks.filter(block => block.type === 'text').map(block => block.text);
  if (strings.some(text => typeof text !== 'string')) throw new ProviderError('INVALID_PROVIDER_RESULT');
  const uses = blocks.filter(block => block.type === 'tool_use');
  const thinking = displayReasoning ? blocks.filter(block => block.type === 'thinking') : [];
  const signedThinking = displayReasoning && uses.length && blocks.some(block => ['thinking', 'redacted_thinking'].includes(block.type));
  return { text: strings.join('\n'), reasoning: thinking.map(block => block.thinking).join('\n'),
    toolCalls: uses.map(block => ({ id: block.id, name: block.name, arguments: JSON.stringify(block.input) })),
    ...(signedThinking ? { reasoningBlocks: blocks } : {}) };
}

export function textResult(modelId, { text = '', reasoning = '', toolCalls = [], reasoningBlocks, responseItems }, options) {
  const advanced = options.reasoning !== undefined || options.tools !== undefined || options.memory !== undefined ||
    toolCalls.length || reasoning || reasoningBlocks;
  if (typeof text !== 'string' || text.includes('\u0000') || typeof reasoning !== 'string' || reasoning.includes('\u0000')) {
    throw new ProviderError('INVALID_PROVIDER_RESULT');
  }
  if ((advanced && Buffer.byteLength(text) > 64 * 1024) || Buffer.byteLength(reasoning) > 128 * 1024) {
    throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
  }
  if(responseItems && (responseItems.length>64 || Buffer.byteLength(JSON.stringify(responseItems))>256*1024))throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
  validatedToolCalls(toolCalls);
  if (!text.trim() && !toolCalls.length) throw new ProviderError('INVALID_PROVIDER_RESULT');
  if (reasoningBlocks?.some(block => (block.type === 'thinking' && !block.signature) ||
      (block.type === 'redacted_thinking' && !block.data))) throw new ProviderError('INVALID_PROVIDER_RESULT');
  return { type: 'text', text, modelId, ...(advanced ? { reasoning, toolCalls, ...(reasoningBlocks ? { reasoningBlocks } : {}),...(responseItems?{responseItems}:{}) } : {}) };
}

export async function generateText(route, payload, call) {
  const { protocol, model } = route;
  const prompt = textPrompt(payload);
  const options = payload.capabilityId === 'model.chat' ? payload.parameters : {};
  const messages = options.messages ?? [{ role: 'user', content: prompt }];
  const displayReasoning = options.reasoning === 'auto';
  let text;
  let data;
  switch (protocol) {
    case 'chat-completions': {
      data = await call(...textRequest(route, messages, options));
      const { message, finish_reason: reason } = data?.choices?.[0] ?? {};
      if (reason === 'content_filter') throw new ProviderError('MODEL_CONTENT_BLOCKED');
      if (reason === 'length') throw new ProviderError('MODEL_RESPONSE_INCOMPLETE');
      const toolCalls = message?.tool_calls ?? [];
      if (!Array.isArray(toolCalls) || (reason === 'tool_calls' && !toolCalls.length)) throw new ProviderError('INVALID_PROVIDER_RESULT');
      return textResult(route.id, {
        text: message?.content ?? '',
        reasoning: displayReasoning ? completionReasoning(message) : '',
        toolCalls: toolCalls.map(entry => ({ id: entry?.id, name: entry?.function?.name, arguments: entry?.function?.arguments })),
      }, options);
    }
    case 'responses':
      return textResult(route.id, responsesText(await call(...textRequest(route, messages, options)), displayReasoning), options);
    case 'anthropic-messages':
      data = await call(...textRequest(route, messages, options));
      if (['max_tokens', 'refusal'].includes(data?.stop_reason)) throw new ProviderError('MODEL_RESPONSE_INCOMPLETE');
      return textResult(route.id, anthropicText(data?.content, displayReasoning), options);
    case 'gemini-content': {
      const { instruction, turns } = splitSystemMessages(messages);
      data = await call('models/' + encodeURIComponent(model) + ':generateContent', {
        contents: turns.map(message => ({ role: message.role === 'assistant' ? 'model' : 'user', parts: [{ text: chatText(message.content) }] })),
        systemInstruction: instruction === undefined ? undefined : { parts: [{ text: instruction }] },
      });
      if (data?.candidates?.[0]?.finishReason && data.candidates[0].finishReason !== 'STOP') throw new ProviderError('MODEL_RESPONSE_INCOMPLETE');
      text = data?.candidates?.[0]?.content?.parts?.filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join('\n');
      break;
    }
    case 'cohere-chat':
      data = await call('chat', { model, messages: messages.map(message => ({ role: message.role, content: chatText(message.content) })) });
      if (data?.finish_reason && data.finish_reason.toLowerCase() !== 'complete') throw new ProviderError('MODEL_RESPONSE_INCOMPLETE');
      text = data?.message?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n');
      break;
    case 'ollama-chat':
      data = await call('chat', { model, messages: messages.map(message => ({ role: message.role, content: chatText(message.content) })), stream: false });
      text = data?.message?.content;
      break;
    default:
      throw new ProviderError('CAPABILITY_UNAVAILABLE');
  }
  return textResult(route.id, { text }, options);
}
