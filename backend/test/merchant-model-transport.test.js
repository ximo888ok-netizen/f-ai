import assert from 'node:assert/strict';
import dns from 'node:dns';
import { createServer } from 'node:http';
import test from 'node:test';
import { lookupPublicModelHost, merchantModelTransport } from '../src/merchant-model-transport.js';
import { createMerchantModelAdapter } from '../src/models.js';

const definition = { id: 'shop-chat', model: 'vendor-chat', protocol: 'chat-completions', checkModels: true, streamText: true };
const messages = [{ role: 'user', content: '订单进度' }];
const payload = { capabilityId: 'model.chat', parameters: { messages }, assets: [] };
const credential = 'merchant-fixture-key';

function adapter(baseUrl, trustedOrigins = '', extra = {}) {
  return createMerchantModelAdapter({ ...definition, baseUrl, ...extra }, credential, trustedOrigins);
}

test('merchant endpoints accept public HTTPS gateways and reject nonpublic or credential-bearing URLs', () => {
  for (const url of ['https://gateway.example.com:9443/teams/a/v1', 'https://8.8.8.8/v1', 'https://[2606:4700:4700::1111]']) {
    assert.equal(adapter(url).info.model, 'vendor-chat');
  }
  for (const url of [
    'http://gateway.example.com', 'https://localhost', 'https://api.localhost.', 'https://printer.local',
    'https://10.1.2.3', 'https://127.0.0.1', 'https://192.0.2.1', 'https://224.0.0.1', 'https://[::1]',
    'https://[fc00::1]', 'https://[::ffff:192.0.2.1]', 'https://[2002::1]', 'https://[2001:db8::1]',
    'https://[3fff::1]', 'https://key@gateway.example.com', 'https://gateway.example.com?key=value',
    'https://gateway.example.com#fragment',
  ]) {
    assert.throws(() => adapter(url), /baseUrl/);
  }
});

test('a deployment exception matches the exact origin and cannot be set by a merchant definition', () => {
  const origin = 'http://127.0.0.1:8991';
  assert.equal(adapter(origin + '/v1', origin).info.id, definition.id);
  assert.throws(() => adapter(origin, 'http://127.0.0.1:8992'), /baseUrl/);
  assert.throws(() => adapter(origin, '', { trustedOrigins: origin }), /baseUrl/);
  assert.throws(() => adapter(origin, origin + '/v1'), /trusted origins/i);
  assert.throws(() => adapter(origin, origin, { protocol: 'json-http' }), /protocol/i);
  assert.throws(() => adapter(origin, origin, { keyEnv: 'UNRELATED_SETTING' }), /credential/i);
});

test('the socket resolver hands the connector only the addresses it checked, rejecting mixed DNS answers', async t => {
  const resolve = all => new Promise((accept, reject) => {
    lookupPublicModelHost('vendor.example.com', { all }, (error, records, family) => {
      if (error) reject(error); else accept(all ? records : { address: records, family });
    });
  });
  const records = [{ address: '8.8.8.8', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }];
  t.mock.method(dns, 'lookup', (hostname, options, callback) => {
    assert.equal(options.all, true);
    callback(null, records);
  });
  assert.deepEqual(await resolve(true), records);
  assert.deepEqual(await resolve(false), records[0]);
  records.push({ address: '192.0.2.1', family: 4 });
  await assert.rejects(resolve(true), /public/i);
  await assert.rejects(resolve(false), /public/i);
});

test('the public transport enforces its origin and a validated DNS answer at connection time', async t => {
  t.mock.method(dns, 'lookup', (hostname, options, callback) => callback(null, []));
  const { base, fetcher } = merchantModelTransport('https://vendor.example.test/v1');
  assert.throws(() => fetcher(new URL('https://different.example.test/v1'), {}), /baseUrl/);
  await assert.rejects(fetcher(base, {}), error => /public addresses/.test(error.cause?.message));
});

test('native merchant adapters call their configured origin for discovery, generation, streaming and polling', async t => {
  const calls = [];
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const part of req) body.push(part);
    const json = body.length ? JSON.parse(Buffer.concat(body)) : null;
    calls.push([req.method, req.url, req.headers.authorization]);
    if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: definition.model }] }));
    else if (json?.stream) {
      res.setHeader('content-type', 'text/event-stream');
      res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '已发货' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    } else if (req.url === '/v1/chat/completions') {
      res.end(JSON.stringify({ choices: [{ message: { content: json.messages[0].content }, finish_reason: 'stop' }] }));
    } else if (req.url === '/v1/tasks/job-1') res.end(JSON.stringify({ status: 'SUCCEEDED', output: ['https://cdn.example.com/out.mp4'] }));
    else if (req.url === '/redirect/models') res.writeHead(307, { location: '/v1/models' }).end();
    else res.writeHead(404).end();
  });
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const chat = adapter(origin + '/v1', origin);
  await chat.check();
  assert.equal((await chat.run({}, payload)).text, messages[0].content);
  const chunks = [];
  assert.equal((await chat.streamText(payload, (i, part) => chunks.push(part))).text, '已发货');
  assert.equal(chunks.join(''), '已发货');
  const video = adapter(origin + '/v1', origin, { protocol: 'runway-video', checkModels: false, streamText: false });
  assert.equal((await video.poll('job-1')).url, 'https://cdn.example.com/out.mp4');
  await assert.rejects(adapter(origin + '/redirect', origin).check());
  assert.deepEqual(calls, [
    ['GET', '/v1/models'], ['POST', '/v1/chat/completions'], ['POST', '/v1/chat/completions'],
    ['GET', '/v1/tasks/job-1'], ['GET', '/redirect/models'],
  ].map(row => [...row, 'Bearer ' + credential]));
});
