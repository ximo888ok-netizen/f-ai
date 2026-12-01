import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { PGlite } from '@electric-sql/pglite';
import { imageSize } from 'image-size';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { migrate } from '../src/db.js';
import { streamText } from '../src/model-stream.js';
import { generateText, textRequest } from '../src/model-text.js';
import { createProviders } from '../src/providers.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';

const name = 'search_products';
const id = 'call_1';
const args = '{"query":"杯子"}';
const tools = [{ name, description: '查找商品', parameters: { type: 'object',
  properties: { query: { type: 'string' } }, required: ['query'] } }];
const expectedTool = { id, name, arguments: args };
const report = '查找杯子';
const options = { reasoning: 'auto', tools };
const reasoningBlock = { type: 'thinking', thinking: report, signature: 'opaque-signature' };
const toolBlock = { type: 'tool_use', id, name, input: JSON.parse(args) };
const redactedBlock = { type: 'redacted_thinking', data: 'opaque-redaction' };
const responseTool = { type: 'function_call', id: 'fc_1', call_id: id, name, arguments: args };
const responseSummary = { type: 'reasoning', id: 'rs_fixture', encrypted_content: 'opaque-encrypted-data', summary: [{ type: 'summary_text', text: report }] };
const completionTool = { id, type: 'function', function: { name, arguments: args } };
const sse = event => 'data: ' + (event === '[DONE]' ? event : JSON.stringify(event)) + '\r\n\r\n';
const choice = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const event = (type, data = {}) => ({ type, ...data });

async function* splitEvents(events) {
  const wire = Buffer.from(events.map(sse).join(''));
  for (let offset = 0; offset < wire.length; offset += 37) yield wire.subarray(offset, offset + 37);
}

function completionFixture(json = args) {
  return [
    choice({ reasoning_content: '查找', content: null, tool_calls: null }), choice({ reasoning: '杯子' }),
    choice({ tool_calls: [{ index: 0, ...completionTool, function: { name, arguments: json.slice(0, 5) } }] }),
    choice({ tool_calls: [{ index: 0, function: { arguments: json.slice(5) } }] }, 'tool_calls'),
    '[DONE]',
  ];
}

function responsesFixture(json = args) {
  const itemId = { item_id: responseTool.id, output_index: 1 };
  return [
    event('response.reasoning_summary_text.delta', { output_index: 0, summary_index: 0, delta: report }),
    event('response.output_item.added', { output_index: 1, item: { ...responseTool, arguments: '' } }),
    event('response.function_call_arguments.delta', { ...itemId, delta: json.slice(0, 5) }),
    event('response.function_call_arguments.delta', { ...itemId, delta: json.slice(5) }),
    event('response.function_call_arguments.done', { ...itemId, arguments: json }),
    event('response.output_item.done', { output_index: 1, item: { ...responseTool, arguments: json } }),
    event('response.completed', { response: { status: 'completed', output: [responseSummary, { ...responseTool, arguments: json }] } }),
  ];
}

function anthropicFixture(json = args) {
  const block = (index, content_block) => event('content_block_start', { index, content_block });
  const delta = (index, type, value) => event('content_block_delta', { index, delta: { type, ...value } });
  const close = index => event('content_block_stop', { index });
  return [
    event('message_start', { message: { role: 'assistant' } }),
    block(0, { ...reasoningBlock, thinking: '', signature: '' }),
    delta(0, 'thinking_delta', { thinking: report }),
    delta(0, 'signature_delta', { signature: reasoningBlock.signature }), close(0),
    block(1, redactedBlock), close(1),
    block(2, { ...toolBlock, input: {} }),
    delta(2, 'input_json_delta', { partial_json: json.slice(0, 5) }),
    delta(2, 'input_json_delta', { partial_json: json.slice(5) }), close(2),
    event('message_delta', { delta: { stop_reason: 'tool_use' } }), event('message_stop'),
  ];
}

const fixtures = [
  ['chat-completions', completionFixture, { choices: [{ message: { reasoning_content: report, tool_calls: [completionTool] }, finish_reason: 'tool_calls' }] }],
  ['responses', responsesFixture, { status: 'completed', output: [responseSummary, responseTool] }],
  ['anthropic-messages', anthropicFixture, { stop_reason: 'tool_use', content: [reasoningBlock, redactedBlock, toolBlock] }],
];

for (const [protocol, fixture, data] of fixtures) {
  test(protocol + ' streams reasoning and assembles a tool-only response', async () => {
    const route = { id: 'test', protocol, model: 'test' };
    const chunks = [];
    const result = await streamText(route, splitEvents(fixture()), (...entry) => chunks.push(entry), options);
    assert.equal(result.text, '');
    assert.equal(result.reasoning, report);
    assert.deepEqual(result.toolCalls, [expectedTool]);
    assert.equal(chunks.map(([, text]) => text).join(''), report);
    assert.ok(chunks.every(([sequence, , kind], i) => sequence === i + 1 && kind === 'reasoning'));
    if (protocol === 'responses') assert.deepEqual(result.responseItems,[responseSummary,responseTool]);
    if (protocol === 'anthropic-messages') assert.deepEqual(result.reasoningBlocks, [reasoningBlock, redactedBlock, toolBlock]);
    else assert.equal(result.reasoningBlocks, undefined);
    await assert.rejects(streamText(route, splitEvents(fixture('{"query":')), () => {}, options), { code: 'INVALID_PROVIDER_RESULT' });
    const nonstream = await generateText(route, {
      capabilityId: 'model.chat', parameters: { ...options, messages: [{ role: 'user', content: '杯子' }] },
    }, async () => data);
    assert.deepEqual(nonstream, result);
  });
}

test('text and reasoning share a cursor and enforce separate byte limits', async () => {
  const route = { id: 'test', protocol: 'chat-completions' };
  const chunks = [];
  const mixed = [choice({ reasoning_content: '判断' }), choice({ content: '回答' }), choice({ reasoning: '检查' }),
    choice({ content: '完毕' }, 'stop'), '[DONE]'];
  const result = await streamText(route, splitEvents(mixed), (...entry) => chunks.push(entry), options);
  assert.deepEqual(chunks, [[1, '判断', 'reasoning'], [2, '回答', 'text'], [3, '检查', 'reasoning'], [4, '完毕', 'text']]);
  assert.equal(result.text, '回答完毕');
  assert.equal(result.reasoning, '判断检查');
  for (const [field, size] of [['content', 64 * 1024], ['reasoning_content', 128 * 1024]]) {
    const oversized = [choice({ [field]: 'x'.repeat(size + 1) }, 'stop'), '[DONE]'];
    await assert.rejects(streamText(route, splitEvents(oversized), () => {}, options), { code: 'PROVIDER_RESPONSE_TOO_LARGE' });
  }
  const hidden = await streamText(route, splitEvents(mixed), () => {}, { reasoning: 'off' });
  assert.equal(hidden.reasoning, '');
});

test('native request bodies map images, tools, tool results and reasoning options', () => {
  const userContent = [{ type: 'text', text: '看看这张图' }, { type: 'image', mediaType: 'image/png', dataBase64: 'aW1hZ2U=' }];
  const messages = [
    { role: 'system', content: 'Instructions' }, { role: 'user', content: userContent },
    { role: 'assistant', content: '', toolCalls: [expectedTool], reasoningBlocks: [reasoningBlock, redactedBlock, toolBlock] },
    { role: 'tool', toolCallId: id, name, content: '查询结果' },
  ];
  const model = 'fixture';
  const data = 'data:image/png;base64,aW1hZ2U=';
  assert.deepEqual(textRequest({ model, protocol: 'chat-completions', reasoning: 'chat-completions-flag', reasoningFlag: 'enable_thinking' },
    messages, options), ['chat/completions', { model, enable_thinking: true, tools: [{ type: 'function', function: tools[0] }], messages: [
    { role: 'system', content: 'Instructions' }, { role: 'user', content: [userContent[0], { type: 'image_url', image_url: { url: data } }] },
    { role: 'assistant', content: null, tool_calls: [completionTool] }, { role: 'tool', tool_call_id: id, content: '查询结果' },
  ] }]);
  assert.deepEqual(textRequest({ model, protocol: 'responses', reasoning: 'native' }, messages, options), ['responses', {
    model, store: false, include: ['reasoning.encrypted_content'], reasoning: { effort: 'medium', summary: 'auto' }, tools: [{ type: 'function', ...tools[0], strict: false }],
    input: [{ role: 'system', content: 'Instructions' },
      { role: 'user', content: [{ type: 'input_text', text: userContent[0].text }, { type: 'input_image', image_url: data, detail: 'auto' }] },
      { type: 'function_call', call_id: id, name, arguments: args }, { type: 'function_call_output', call_id: id, output: '查询结果' }],
  }]);
  assert.deepEqual(textRequest({ model, protocol: 'anthropic-messages', reasoning: 'native' }, messages, options), ['messages', {
    model, max_tokens: 8192, thinking: { type: 'enabled', budget_tokens: 4096 }, system: 'Instructions',
    tools: [{ name, description: tools[0].description, input_schema: tools[0].parameters }],
    messages: [{ role: 'user', content: [userContent[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aW1hZ2U=' } }] },
      { role: 'assistant', content: [reasoningBlock, redactedBlock, toolBlock] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: '查询结果' }] }],
  }]);
  const [, adaptive] = textRequest({ model: 'claude-sonnet-4-6', protocol: 'anthropic-messages', reasoning: 'native' },
    [{ role: 'system', content: 'Memory' }, ...messages], options);
  assert.deepEqual(adaptive.thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal(adaptive.system, 'Memory\n\nInstructions');
  assert.ok(adaptive.messages.every(message => message.role !== 'system'));
});

test('chat image assets are scoped, typed and resized, and task SSE labels both text channels', async t => {
  const db = new PGlite();
  const providers = createProviders();
  const shops = new Map();
  const imageModel = { id: 'vision-chat', model: 'fixture', kind: 'text', protocol: 'chat-completions',
    capabilities: ['model.chat'], vision: true, streamText: true };
  let received;
  providers.set('model:vision-chat', { info: imageModel, supports: capability => capability.id === 'model.chat',
    async streamText(payload, write) {
      received = payload.parameters.messages;
      await write(1, report, 'reasoning');
      await write(2, '查到商品', 'text');
      return { type: 'text', text: '查到商品', reasoning: report, toolCalls: [], modelId: imageModel.id };
    },
  });
  providers.set('model:plain-chat', { info: { ...imageModel, id: 'plain-chat', vision: false, streamText: false },
    supports: capability => capability.id === 'model.chat' });
  const app = await buildAuthTestApp({ db, providers, shops });
  t.after(async () => { await app.close(); await db.close(); });
  await migrate(db);
  async function send(method, url, statusCode, headers, payload) {
    const response = await app.inject({ method, url, headers, payload });
    assert.equal(response.statusCode, statusCode, response.body);
    return url.endsWith('/stream') ? response.body : response.json();
  }
  async function register(displayName) {
    return send('POST', '/v1/auth/register', 201, {}, await registrationPayload(app, {
      displayName, email: displayName + '@example.test', password: 'agent-stream-fixture-1234', type: 'personal',
    }));
  }
  const owner = await register('agent-stream-owner');
  const other = await register('agent-stream-other');
  const workspace = owner.workspaces[0].id;
  const headers = { authorization: 'Bearer ' + owner.token, 'x-workspace-id': workspace };
  await provisionCredits(db, workspace, owner.account.id, 20, 'agent-stream-balance');
  await db.query("INSERT INTO memberships(workspace_id,account_id,role) VALUES ($1,$2,'member')", [workspace, other.account.id]);
  const bytes = await createCanvas(1600, 200).encode('png');
  async function upload(accountId, workspaceId, restricted = false, type = 'image/png') {
    const assetId = randomUUID();
    await db.query(`INSERT INTO assets(id,workspace_id,account_id,name,media_type,source,purpose,data,rights_restricted)
      VALUES ($1,$2,$3,'fixture',$4,'fixture','fixture',$5,$6)`, [assetId, workspaceId, accountId, type, bytes, restricted]);
    return assetId;
  }
  const own = await upload(owner.account.id, workspace);
  const otherAccount = await upload(other.account.id, workspace);
  const restricted = await upload(owner.account.id, workspace, true);
  const wrongType = await upload(owner.account.id, workspace, false, 'video/mp4');
  const otherWorkspace = await upload(other.account.id, other.workspaces[0].id);
  const submit = (assetId, statusCode, modelId = 'vision-chat', stream = true) => send('POST', '/v1/tasks', statusCode, headers, {
    capabilityId: 'model.chat', modelId, mode: 'chat', idempotencyKey: randomUUID(), parameters: { stream, reasoning: 'auto',
      messages: [
        { role: 'system', content: '只使用所给的商品事实' },
        { role: 'user', content: [{ type: 'text', text: '请查看商品图' }, { type: 'image', assetId }] },
      ],
    },
  });
  await submit(otherAccount, 404);
  await submit(otherWorkspace, 404);
  await submit(restricted, 404);
  await submit(wrongType, 400);
  assert.equal((await submit(own, 400, 'plain-chat', false)).error.code, 'MODEL_VISION_UNAVAILABLE');
  const task = await submit(own, 202);
  const path = '/v1/tasks/' + task.id;
  assert.equal(await workOnce({ db, providers, shops }), true);
  const stream = await send('GET', path + '/stream', 200, headers);
  assert.match(stream, /id: 1\nevent: delta\ndata: .*"kind":"reasoning"/);
  assert.match(stream, /id: 2\nevent: delta\ndata: .*"kind":"text"/);
  assert.equal(received[0].content, '只使用所给的商品事实');
  assert.equal(received[1].content[0].text, '请查看商品图');
  const part = received[1].content[1];
  assert.equal(part.mediaType, 'image/png');
  assert.equal(imageSize(Buffer.from(part.dataBase64, 'base64')).width, 1568);

  const followup = await send('POST', '/v1/tasks', 202, headers, {
    capabilityId: 'model.chat', modelId: 'vision-chat', mode: 'chat', idempotencyKey: randomUUID(),
    parameters: { stream: true, ...options, messages: [
      { role: 'user', content: '查找杯子' },
      { role: 'assistant', content: '', toolCalls: [expectedTool], reasoningBlocks: [reasoningBlock, redactedBlock, toolBlock] },
      { role: 'tool', toolCallId: id, name, content: '查询结果' },
    ] },
  });
  assert.equal(await workOnce({ db, providers, shops }), true);
  assert.equal((await send('GET', '/v1/tasks/' + followup.id, 200, headers)).state, 'succeeded');
  assert.deepEqual(received.at(-1), { role: 'tool', toolCallId: id, name, content: '查询结果' });
});
