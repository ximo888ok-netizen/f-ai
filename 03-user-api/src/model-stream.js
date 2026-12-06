import { ProviderError } from './model-http.js';
import { parseToolArguments } from './model-chat.js';
import { anthropicText, completionReasoning, responsesText, textResult } from './model-text.js';

export const maxTextChunks=4096;
const maximumWireBytes=512*1024;
const maximumTextBytes=64*1024;
const maximumReasoningBytes=128*1024;
const doneMarker = Symbol('done');
const incomplete = () => new ProviderError('MODEL_RESPONSE_INCOMPLETE');
const invalidEvent = () => new ProviderError('INVALID_PROVIDER_RESULT');

async function* dataEvents(stream) {
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let buffer='';
  let data=[];
  let size=0;
  try {
    for await (const bytes of stream) {
      size+=bytes.byteLength;
      if (size>maximumWireBytes) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
      buffer+=decoder.decode(bytes,{stream:true});
      let newline;
      while ((newline=buffer.indexOf('\n'))>=0) {
        const line=buffer.slice(0,newline).replace(/\r$/,'');
        buffer=buffer.slice(newline+1);
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /,''));
        if (!line && data.length) {
          const record = data.join('\n');
          data=[];
          if (record === '[DONE]') yield doneMarker;
          else {
            let event;
            try { event = JSON.parse(record); } catch { throw invalidEvent(); }
            if (!event || typeof event !== 'object' || Array.isArray(event)) throw invalidEvent();
            yield event;
          }
        }
      }
    }
    decoder.decode();
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('MODEL_STREAM_INTERRUPTED');
  }
}

const deltaOf = (kind, text) => ({ kind, text: textDelta(text) });

async function* chatCompletions(events, displayReasoning) {
  let finished = false;
  let hasTools = false;
  for await (const event of events) {
    if (event === doneMarker) {
      if (!finished) throw incomplete();
      return;
    }
    if (event.error || !Array.isArray(event.choices)) throw invalidEvent();
    const choice = event.choices.find(entry => entry?.index === 0);
    if (!choice) continue;
    const { content, tool_calls: tools } = choice.delta ?? {};
    const reasoning = displayReasoning ? completionReasoning(choice.delta) : '';
    if (finished && (content || reasoning || tools || choice.finish_reason)) throw invalidEvent();
    if (content != null) yield deltaOf('text', content);
    if (displayReasoning) yield deltaOf('reasoning', reasoning);
    if (tools != null) {
      if (!Array.isArray(tools)) throw invalidEvent();
      if (tools.length) hasTools = true;
      for (const tool of tools) {
        if (!tool || (tool.type && tool.type !== 'function')) throw invalidEvent();
        yield { toolCall: { index: index(tool.index), id: tool.id ?? undefined, name: tool.function?.name ?? undefined,
          argumentsDelta: tool.function?.arguments ?? undefined } };
      }
    }
    if (choice.finish_reason === 'content_filter') throw new ProviderError('MODEL_CONTENT_BLOCKED');
    if (choice.finish_reason === 'tool_calls' && !hasTools) throw invalidEvent();
    if (['stop', 'tool_calls'].includes(choice.finish_reason)) finished = true;
    else if (choice.finish_reason) throw incomplete();
  }
  throw incomplete();
}

function textDelta(value) {
  if (typeof value !== 'string') throw invalidEvent();
  return value;
}

function index(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw invalidEvent();
  return value;
}

async function* openAIResponses(events, displayReasoning) {
  let output = -1;
  let part = -1;
  let summaryOutput = -1;
  let summaryPart = -1;
  const itemIds = new Map();
  for await (const event of events) {
    if (event === doneMarker) break;
    switch (event.type) {
      case 'response.refusal.delta':
      case 'response.refusal.done':
        throw new ProviderError('MODEL_CONTENT_BLOCKED');
      case 'error':
      case 'response.failed':
      case 'response.incomplete':
        if (event.response?.incomplete_details?.reason === 'content_filter') throw new ProviderError('MODEL_CONTENT_BLOCKED');
        throw incomplete();
      case 'response.output_text.delta': {
        const nextOutput = index(event.output_index);
        const nextPart = index(event.content_index);
        const delta = textDelta(event.delta);
        const newPart = nextOutput !== output || nextPart !== part;
        // The workbench appends text in order, so a provider may not reopen an earlier part.
        if (nextOutput < output || (nextOutput === output && nextPart < part)) throw invalidEvent();
        yield deltaOf('text', (newPart && output >= 0 ? '\n' : '') + delta);
        output = nextOutput;
        part = nextPart;
        break;
      }
      case 'response.reasoning_summary_text.delta': {
        if (!displayReasoning) break;
        const nextOutput = index(event.output_index);
        const nextPart = index(event.summary_index);
        if (nextOutput < summaryOutput || (nextOutput === summaryOutput && nextPart < summaryPart)) throw invalidEvent();
        const separator = summaryOutput >= 0 && (nextOutput !== summaryOutput || nextPart !== summaryPart) ? '\n' : '';
        yield deltaOf('reasoning', separator + textDelta(event.delta));
        summaryOutput = nextOutput;
        summaryPart = nextPart;
        break;
      }
      case 'response.output_item.added':
      case 'response.output_item.done': {
        if (event.item?.type !== 'function_call') break;
        const position = index(event.output_index);
        if (event.type === 'response.output_item.added') itemIds.set(position, event.item.id);
        yield { toolCall: { index: position, id: event.item.call_id, name: event.item.name,
          ...(event.type === 'response.output_item.done' ? { argumentsDone: event.item.arguments } : { argumentsDelta: event.item.arguments }),
        } };
        break;
      }
      case 'response.function_call_arguments.delta':
      case 'response.function_call_arguments.done': {
        const position = index(event.output_index);
        if (!itemIds.has(position) || (event.item_id !== undefined && itemIds.get(position) !== event.item_id)) throw invalidEvent();
        yield { toolCall: { index: position, ...(event.type.endsWith('.done')
          ? { argumentsDone: textDelta(event.arguments) } : { argumentsDelta: textDelta(event.delta) }) } };
        break;
      }
      case 'response.completed':
        yield { final: responsesText(event.response, displayReasoning) };
        return;
    }
  }
  throw incomplete();
}

async function* anthropicMessages(events, displayReasoning) {
  let started = false;
  let block = null;
  let nextIndex = 0;
  let visibleBlocks = 0;
  let thinkingBlocks = 0;
  let stopReason;
  const assistantBlocks = [];
  for await (const event of events) {
    if (event === doneMarker) break;
    switch (event.type) {
      case 'message_start':
        if (started || event.message?.role !== 'assistant') throw invalidEvent();
        started = true;
        break;
      case 'content_block_start': {
        const type = event.content_block?.type;
        if (!started || stopReason || block || index(event.index) !== nextIndex || typeof type !== 'string') throw invalidEvent();
        if (nextIndex >= 64) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
        block = { index: nextIndex++, content: { ...event.content_block }, arguments: '' };
        if (type === 'text') yield deltaOf('text', (visibleBlocks++ ? '\n' : '') + textDelta(block.content.text));
        if (type === 'thinking' && displayReasoning) {
          yield deltaOf('reasoning', (thinkingBlocks++ ? '\n' : '') + textDelta(block.content.thinking));
        }
        break;
      }
      case 'content_block_delta': {
        if (!block || block.index !== event.index) throw invalidEvent();
        const { content } = block;
        const delta = event.delta ?? {};
        if (content.type === 'text' && delta.type === 'text_delta') {
          const text = textDelta(delta.text);
          content.text += text;
          yield deltaOf('text', text);
        }
        if (content.type === 'thinking' && displayReasoning) {
          if (delta.type === 'thinking_delta') {
            const text = textDelta(delta.thinking);
            content.thinking += text;
            yield deltaOf('reasoning', text);
          }
          if (delta.type === 'signature_delta') content.signature = (content.signature ?? '') + textDelta(delta.signature);
        }
        if (content.type === 'tool_use' && delta.type === 'input_json_delta') block.arguments += textDelta(delta.partial_json);
        break;
      }
      case 'content_block_stop': {
        if (!block || block.index !== event.index) throw invalidEvent();
        const { content } = block;
        if (content.type === 'tool_use') {
          const args = block.arguments || JSON.stringify(content.input);
          content.input = parseToolArguments(args);
          yield { toolCall: { index: block.index, id: content.id, name: content.name, argumentsDone: args } };
        }
        if (['thinking', 'redacted_thinking', 'text', 'tool_use'].includes(content.type)) assistantBlocks.push(content);
        block = null;
        break;
      }
      case 'message_delta':
        if (!started || block) throw invalidEvent();
        stopReason = event.delta?.stop_reason ?? stopReason;
        break;
      case 'error':
        throw new ProviderError('MODEL_STREAM_INTERRUPTED');
      case 'message_stop':
        if (stopReason === 'refusal') throw new ProviderError('MODEL_CONTENT_BLOCKED');
        if (!started || block || !['end_turn', 'stop_sequence', 'tool_use'].includes(stopReason)) throw incomplete();
        yield { reasoningBlocks: anthropicText(assistantBlocks, displayReasoning).reasoningBlocks };
        return;
    }
  }
  throw incomplete();
}

const readers = new Map([
  ['chat-completions', chatCompletions],
  ['responses', openAIResponses],
  ['anthropic-messages', anthropicMessages],
]);

export const supportsTextStream = protocol => readers.has(protocol);

function addToolDelta(calls, delta) {
  const { index: i, id, name, argumentsDelta, argumentsDone } = delta;
  if (!calls.has(i) && calls.size >= 16) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
  const call = calls.get(i) ?? { arguments: '' };
  for (const [key, value] of [['id', id], ['name', name]]) {
    if (value === undefined) continue;
    if (typeof value !== 'string' || (call[key] !== undefined && call[key] !== value)) throw invalidEvent();
    call[key] = value;
  }
  if (argumentsDelta !== undefined) {
    if (call.done) throw invalidEvent();
    call.arguments += textDelta(argumentsDelta);
  }
  if (argumentsDone !== undefined) {
    const args = textDelta(argumentsDone);
    if (call.arguments && call.arguments !== args) throw invalidEvent();
    call.arguments = args;
    call.done = true;
  }
  if (Buffer.byteLength(call.arguments) > 64000) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
  calls.set(i, call);
}

export async function streamText({ id: modelId, protocol }, stream, writeChunk, options = {}) {
  const output = {
    text: { value: '', size: 0, limit: maximumTextBytes },
    reasoning: { value: '', size: 0, limit: maximumReasoningBytes },
  };
  const calls = new Map();
  let reasoningBlocks;
  let final;
  let pending = '';
  let pendingKind;
  let lastWrite = 0;
  let sequence = 0;
  async function flush() {
    if (!pending) return;
    if (++sequence > maxTextChunks) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
    await writeChunk(sequence, pending, pendingKind);
    lastWrite = Date.now();
    pending = '';
  }
  const read = readers.get(protocol);
  if (!read) throw new ProviderError('MODEL_STREAM_UNAVAILABLE');
  for await (const delta of read(dataEvents(stream), options.reasoning === 'auto')) {
    if (delta.toolCall) addToolDelta(calls, delta.toolCall);
    if (delta.final) final = delta.final;
    if (delta.reasoningBlocks) reasoningBlocks = delta.reasoningBlocks;
    if (!delta.text) continue;
    if (delta.text.includes('\u0000')) throw invalidEvent();
    const channel = output[delta.kind];
    channel.size += Buffer.byteLength(delta.text);
    if (channel.size > channel.limit) throw new ProviderError('PROVIDER_RESPONSE_TOO_LARGE');
    channel.value += delta.text;
    if (pendingKind !== delta.kind) await flush();
    pendingKind = delta.kind;
    pending += delta.text;
    if (pending.length >= 512 || Date.now() - lastWrite >= 150) await flush();
  }
  const text = output.text.value;
  let reasoning = output.reasoning.value;
  let toolCalls = [...calls].sort(([a], [b]) => a - b).map(([, { id, name, arguments: args }]) => ({ id, name, arguments: args }));
  if (final) {
    if (final.text !== text) throw incomplete();
    if (toolCalls.length && JSON.stringify(toolCalls) !== JSON.stringify(final.toolCalls)) throw invalidEvent();
    toolCalls = final.toolCalls;
    reasoning ||= final.reasoning;
  }
  const result = textResult(modelId, { text, reasoning, toolCalls, reasoningBlocks, responseItems:final?.responseItems }, options);
  await flush();
  return result;
}
