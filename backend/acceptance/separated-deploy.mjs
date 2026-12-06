import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

// Exercise the packaged HTTP entry points. The only fixture-specific service is the
// in-memory recipient for the two contact codes used to register the test account.
async function json(base, path, { method = 'GET', body, headers = {}, status = 200 } = {}) {
  const response = await fetch(new URL(path, base), {
    method, headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, status, method + ' ' + path + ' returned ' + response.status);
  assert.match(response.headers.get('content-type') ?? '', /application\/json/, path);
  return response.json();
}

// Traverse entry-point references over HTTP, including lazy ES modules, nested CSS,
// fonts and the relative stylesheet at the web root. SPA fallback HTML must fail.
async function assets(base, pages, required) {
  const queue = new Set(pages);
  for (const path of queue) {
    const url = new URL(path, base);
    const res = await fetch(url);
    assert.equal(res.status, 200, url.href);
    const type = res.headers.get('content-type') ?? '';
    const patterns = [];
    if (pages.includes(path)) {
      assert.match(type, /text\/html/, path);
      patterns.push(/(?:src|href)=["']((?:\/studio\/|\.\/)[^"']+)["']/g);
    } else if (path.endsWith('.js')) {
      assert.match(type, /javascript/, path);
      patterns.push(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.\.?\/[^"']+\.js)["']/g);
    } else if (path.endsWith('.css')) {
      assert.match(type, /text\/css/, path);
      patterns.push(/url\(\s*["']?((?:\/studio\/|\.\.?\/|[\w-]+[./])[\w./-]+)["']?\s*\)/g);
    } else {
      assert.doesNotMatch(type, /text\/html/, path);
    }
    if (!patterns.length) { await res.arrayBuffer(); continue; }
    const content = await res.text();
    for (const pattern of patterns) {
      for (const [, reference] of content.matchAll(pattern)) {
        queue.add(new URL(reference, url).pathname);
      }
    }
  }
  for (const path of required) assert.ok(queue.has(path), 'Missing dependency from page: ' + path);
  console.log(base + ' served ' + queue.size + ' referenced resources');
}

const videoResources = ['/studio/live-product-video.js', '/studio/live-product-video.css'];
async function clientConfig(base) {
  const response = await fetch(new URL('/studio/studio-config.js', base));
  assert.equal(response.status, 200);
  const browser = { location: new URL(base) };
  runInNewContext(await response.text(), browser);
  return browser.__FAI_CONFIG__;
}
const [mode, input, outputDir] = process.argv.slice(2);
if (mode === 'desktop') {
  const base = input;
  const config = await clientConfig(base);
  assert.equal(config.apiBaseUrl, base);
  assert.equal(config.adminApiBaseUrl, base);
  assert.equal(config.authMode, 'cookie');
  assert.equal((await json(base, '/ready')).status, 'ready');
  await assets(base, ['/'], videoResources);
  assert.equal((await fetch(new URL('/merchant', base))).status, 404);
  const headers = { 'x-fai-studio-session': 'cookie', origin: base };
  const login = await fetch(new URL('/v1/auth/desktop-trial', base), {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: '本机测试账号', password: '1' }),
  });
  assert.equal(login.status, 200, 'desktop trial session');
  const session = await login.json();
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  assert.equal((await json(base, '/v1/auth/me', { headers: { ...headers, cookie } })).account.id, session.account.id);
  console.log('Isolated PGlite workspace opened a desktop trial session');
} else if (mode === 'web') {
  const user = 'http://127.0.0.1';
  const admin = 'http://127.0.0.1:8080';
  for (const base of [user, admin]) assert.equal((await json(base, '/ready')).status, 'ready');
  const payload = JSON.parse(await readFile(input, 'utf8'));
  const session = await json(user, '/v1/auth/register', { method: 'POST', status: 201, body: payload });
  const headers = { authorization: 'Bearer ' + session.token, 'x-workspace-id': session.workspaces[0].id };
  for (const base of [user, admin]) {
    assert.equal((await clientConfig(base)).authMode, 'bearer');
    assert.equal((await json(base, '/v1/auth/me', { headers })).account.id, session.account.id);
    assert.equal((await json(base, '/v1/merchant/context', { headers })).workspaceId, session.workspaces[0].id);
    assert.ok(Array.isArray((await json(base, '/v1/projects', { headers })).items));
    assert.equal((await json(base, '/v1/video-export/status', { headers })).available, true);
  }
  const modelsPath = '/v1/models?capabilityId=model.chat';
  const models = await json(user, modelsPath, { headers });
  assert.ok(models.items.some(model => model.id === 'smoke-planner' && model.capabilities.includes('model.chat')));
  await json(user, '/v1/settings/model-defaults', {
    headers, method: 'PUT', body: { text: 'smoke-planner', image: null, video: null },
  });
  assert.ok((await json(user, modelsPath, { headers })).items.some(model => model.id === 'smoke-planner' && model.preferred));
  await assets(user, ['/'], videoResources);
  await assets(admin, ['/merchant', '/platform'], ['/studio/merchant.js', '/studio/platform-console.js']);
  const root = '/v1/media/product-storyboards';
  const upload = await json(user, '/v1/assets', {
    headers, method: 'POST', status: 201, body: {
      name: 'synthetic.png', mediaType: 'image/png', source: 'synthetic', purpose: 'deployment smoke',
      dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==',
    },
  });
  const draft = await json(user, root + '/generate', {
    headers, method: 'POST', body: {
      product: { title: '合成测试杯', assets: [{ id: upload.id, name: upload.name, role: '主图' }] },
      brief: { text: '展示杯身和商品细节', dur: 10, ratio: '9:16' }, mode: 'local', idempotencyKey: randomUUID(),
    },
  });
  assert.equal(draft.generation.source, 'local');
  const path = root + '/' + randomUUID();
  const saved = await json(user, path, { method: 'PUT', headers, body: { revision: 0, storyboard: draft.storyboard } });
  const delivery = await json(user, path + '/export', { method: 'POST', headers, body: { revision: saved.revision } });
  assert.deepEqual(delivery.outputs.map(o => o.ratio), ['9:16', '1:1', '16:9']);
  assert.equal((await json(user, path, { headers })).delivery.id, delivery.id);
  for (const output of delivery.outputs) {
    const res = await fetch(new URL(output.downloadUrl, user), { headers });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /video\/mp4/);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.equal(bytes.toString('ascii', 4, 8), 'ftyp');
    await writeFile(join(outputDir, output.width + 'x' + output.height + '.mp4'), bytes);
  }
  console.log('Both web origins verified shared identity, role-specific APIs and all three MP4 downloads');
} else {
  throw Error('Expected web <registration.json> <output-directory> or desktop <loopback-origin>');
}
