import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { createProviders, ProviderError } from '../src/providers.js';
import { provisionCredits } from '../src/wallet.js';
import { workOnce } from '../src/worker.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

test('merchant activity follows member submissions, workspace routing and actual ledger settlement', async t => {
  const db = new PGlite(), dedicated = new PGlite();
  const providers = createProviders();
  const realtimeVoice = new Map();
  let fail = false;
  providers.set('model:writer', {
    info: { id: 'writer', capabilities: ['model.chat'] }, supports: cap => cap.id === 'model.chat',
    run: async () => {
      if (fail) throw new ProviderError('unsafe upstream error with PRIVATE_INPUT');
      return { type: 'text', text: 'PRIVATE_OUTPUT' };
    },
  });
  let app;
  t.after(async () => { await app?.close(); await dedicated.close(); await db.close(); });
  await migrate(db);
  await migrate(dedicated);
  app = await buildAuthTestApp({ db, providers, realtimeVoice, dedicatedDatabases: new Map([['merchant', dedicated]]) });
  async function send(method, url, status, headers, payload) {
    const response = await app.inject({ method, url, headers, payload });
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  }
  async function register(name, type) {
    const session = await send('POST', '/v1/auth/register', 201, {}, await registrationPayload(app, {
      type, email: name + '@example.test', displayName: name, workspaceName: name, password: 'merchant-activity-test',
    }));
    return { account: session.account, headers: { authorization: 'Bearer ' + session.token, 'x-workspace-id': session.workspaces[0].id } };
  }
  const owner = await register('Owner', 'enterprise');
  const member = await register('Writer', 'personal');
  const admin = await register('Admin', 'enterprise');
  const workspace = owner.headers['x-workspace-id'];
  async function join(user, role) {
    const invite = await send('POST', '/v1/invitations', 201, owner.headers, { email: user.account.email, role });
    await send('POST', '/v1/invitations/accept', 200, user.headers, { token: invite.token });
    return { ...user.headers, 'x-workspace-id': workspace };
  }
  const memberHeaders = await join(member, 'member'), adminHeaders = await join(admin, 'admin');
  const endpoint = '/v1/merchant/activity';
  const activity = (params = {}, headers = owner.headers) => send('GET', endpoint + '?' + new URLSearchParams(params), 200, headers);
  await send('GET', endpoint, 401, { 'x-workspace-id': workspace });
  await send('GET', endpoint, 403, member.headers);
  await send('GET', endpoint, 403, memberHeaders);
  await send('GET', endpoint, 404, { ...owner.headers, 'x-workspace-id': admin.headers['x-workspace-id'] });
  await provisionCredits(db, workspace, member.account.id, 30, randomUUID());
  const chat = () => send('POST', '/v1/tasks', 202, memberHeaders, { capabilityId: 'model.chat', mode: 'chat',
    parameters: { messages: [{ role: 'user', content: 'PRIVATE_INPUT' }] }, idempotencyKey: randomUUID() });
  const first = await chat();
  assert.deepEqual((await activity()).totals, { count: '1', reserved: '2', settled: '0', released: '0' });
  await workOnce({ db, providers, shops: new Map() });
  await cutoverWorkspace(db, dedicated, workspace, 'merchant');
  fail = true;
  const failed = await chat();
  await workOnce({ db: dedicated, identityDb: db, providers, shops: new Map() });
  const cancelled = await chat();
  await send('POST', '/v1/tasks/' + cancelled.id + '/cancel', 200, memberHeaders);
  const waiting = await chat();
  const report = await activity({}, adminHeaders);
  assert.deepEqual(report.totals, { count: '4', reserved: '2', settled: '2', released: '4' });
  assert.equal(report.items.find(record => record.id === failed.id).errorCode, 'TASK_EXECUTION_ERROR');
  assert.equal(report.items.find(record => record.id === cancelled.id).released, 2);
  const succeeded = report.items.find(record => record.id === first.id);
  assert.deepEqual(succeeded.modelIds, ['writer']);
  assert.equal(succeeded.state, 'succeeded');
  assert.equal(succeeded.memberName, 'Writer');
  assert.equal(succeeded.capabilityId, 'model.chat');
  assert.equal(succeeded.settled, 2);
  assert(Date.parse(succeeded.startedAt) >= Date.parse(succeeded.createdAt));
  assert(Date.parse(succeeded.updatedAt) >= Date.parse(succeeded.startedAt));
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_|@example|unsafe upstream|password_hash|request_hash|idempotency/);
  assert.deepEqual((await activity({ member: 'wri', modelId: 'writer', state: 'queued', pluginId: 'models' })).items.map(v => v.id), [waiting.id]);
  assert.equal((await activity({ state: 'succeeded', modelId: 'different' })).totals.count, '0');
  const afterLastTask = new Date(Date.parse(waiting.createdAt) + 1000).toISOString();
  assert.equal((await activity({ from: afterLastTask })).totals.count, '0');
  assert.equal((await activity({ until: afterLastTask })).totals.count, '4');
  await send('GET', endpoint + '?' + new URLSearchParams({ from: afterLastTask, until: first.createdAt }), 400, owner.headers);
  assert.equal((await activity({ limit: 1, offset: 1 })).items[0].id, cancelled.id);
  assert.equal((await activity({ limit: 1, offset: 1 })).totals.count, '4');
  assert.equal((await activity({}, admin.headers)).totals.count, '0');
  await send('GET', '/v1/tasks/' + first.id, 404, owner.headers);

  const voiceId = randomUUID(), voiceUrl = '/v1/voice/realtime/sessions/' + voiceId;
  realtimeVoice.set(workspace, { fingerprint: 'private-binding', credits: 3, model: 'realtime/test', voice: 'test', durationSeconds: 60,
    open: async () => ({ answer: 'PRIVATE_SDP', callId: 'PRIVATE_CALL' }), hangup: async () => true });
  const offerSdp = ['v=0','o=- 1 1 IN IP4 127.0.0.1','s=-','t=0 0','m=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=rtpmap:111 opus/48000/2','a=sendrecv','a=ice-ufrag:fixture','a=ice-pwd:local-fixture-password',
    'a=fingerprint:sha-256 ' + Array(32).fill('AB').join(':'),''].join('\r\n');
  await send('PUT', voiceUrl, 201, memberHeaders, { offerSdp });
  await send('DELETE', voiceUrl, 200, memberHeaders);
  const voice = await activity({ modelId: 'realtime/test' });
  assert.deepEqual(voice.totals, { count: '1', reserved: '0', settled: '3', released: '0' });
  assert.equal(voice.items[0].id, voiceId);
  assert.equal(voice.items[0].state, 'closed');
  assert.doesNotMatch(JSON.stringify(voice), /private-binding|PRIVATE_|SDP|fixture-password/);

  for (const [id, capability] of [['speech-reader', 'model.transcribe'], ['speech-writer', 'model.speech']]) {
    providers.set('model:' + id, { info: { id }, signature: id, supports: cap => cap.id === capability });
  }
  providers.get('model:writer').signature = 'writer-signature';
  const audio = await send('POST', '/v1/assets', 201, memberHeaders, { name: 'private-source.mp3', mediaType: 'audio/mpeg',
    source: 'Test recording', purpose: 'Test voice selection', dataBase64: Buffer.from('49443304000000000000', 'hex').toString('base64') });
  const turn = await send('POST', '/v1/tasks', 202, memberHeaders, { capabilityId: 'model.voice-turn', mode: 'chat',
    parameters: { assetIds: [audio.id], transcriptionModelId: 'speech-reader', chatModelId: 'writer', speechModelId: 'speech-writer', voice: 'test' },
    idempotencyKey: randomUUID() });
  const multi = await activity({ modelId: 'speech-reader' });
  assert.deepEqual(multi.items[0].modelIds, ['speech-reader', 'writer', 'speech-writer']);
  assert.deepEqual(multi.totals, { count: '1', reserved: String(turn.cost), settled: '0', released: '0' });
  assert(!JSON.stringify(multi).includes(audio.id));
});
