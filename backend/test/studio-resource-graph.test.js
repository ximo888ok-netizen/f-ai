import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { registerStudio, studioPublicFiles } from '../src/studio.js';

// Fetch the same URLs a browser resolves, including lazy modules and nested CSS imports.
test('workbench, merchant and platform entry points serve their complete static dependency graph', async t => {
  const app = Fastify();
  t.after(() => app.close());
  registerStudio(app);
  const origin = 'http://studio.test';
  const queue = new Set(['/', '/merchant', '/platform']);
  for (const path of queue) {
    const response = await app.inject({ method: 'GET', url: path });
    assert.equal(response.statusCode, 200, path);
    const type = response.headers['content-type'];
    const patterns = [];
    if (type.startsWith('text/html')) {
      patterns.push(/(?:src|href)=["'](\/studio\/[^"']+)["']/g);
    }
    if (type.startsWith('text/css') || type.startsWith('text/html')) {
      patterns.push(/url\(\s*["']?((?:\/studio\/|\.\.?\/|[\w-]+[./])[\w./-]+)["']?\s*\)/g);
    }
    if (type.startsWith('text/javascript')) {
      patterns.push(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.\.?\/[^"']+\.js)["']/g);
    }
    for (const pattern of patterns) {
      for (const [, reference] of response.body.matchAll(pattern)) {
        const asset = new URL(reference, origin + path);
        assert.equal(asset.origin, origin);
        queue.add(asset.pathname);
      }
    }
  }
  for (const path of ['/studio/image-generation/product-plans.js', '/studio/media-skill-desk.js',
    '/studio/live-commerce-sdk.js', '/studio/live-copy-drafts.js', '/studio/merchant.js', '/studio/dot-matrix-switch.js', '/studio/platform-console.js']) {
    assert.ok(queue.has(path), 'Entry points must reach ' + path);
  }
  t.diagnostic('Validated ' + queue.size + ' page and asset URLs');
});
test('only the workbench account menu can provide a merchant dashboard destination', async t => {
  const app = Fastify();
  t.after(() => app.close());
  registerStudio(app);
  for (const file of studioPublicFiles.filter(f => f === 'ai.html' || (f.endsWith('.js') && !/^(merchant|platform|live-account-menu\.js$)/.test(f)))) {
    const response = await app.inject({ method:'GET', url:file === 'ai.html' ? '/' : '/studio/' + file });
    assert.equal(response.statusCode,200,file);
    assert.ok(!/["'`]\/(?:merchant|platform(?:-admin)?)(?:[#/?"'`]|$)|id="merchantLink"/.test(response.body), file + ' exposes an admin destination');
  }
  assert.equal((await app.inject({url:'/merchant'})).statusCode,200);
  const accountMenu = await app.inject({ url: '/studio/live-account-menu.js' });
  assert.match(accountMenu.body, /if \(ctx\.enterprise && ctx\.manager\) \{[\s\S]*?merchant\.href = '\/merchant'/);
  for (const url of ['/', '/studio/live-account-menu.js', '/studio/live-settings.js']) {
    const response = await app.inject({url});
    assert.doesNotMatch(response.body, /data-account-admin|adminEntry\(|href=["']#admin/);
  }
  assert.equal((await app.inject({url:'/studio/admin-demo.js'})).statusCode,404);
});

test('workbench and merchant navigation use the shared labels', async t => {
  const app = Fastify();
  t.after(() => app.close());
  registerStudio(app);
  const markup = (await app.inject({url:'/'})).body;
  const merchant = (await app.inject({url:'/studio/merchant.js'})).body;
  const {workbenchLabels, merchantLabels} = await import('../../前端设计审查/studio-nav-labels.js');
  for (const route of ['home', 'chat', 'aiAssets', 'data', 'capabilities', 'tasks', 'team', 'account', 'settings']) {
    assert.match(markup, new RegExp('data-studio-label="' + route + '"[^>]*>' + workbenchLabels[route] + '<'));
  }
  for (const route of Object.keys(merchantLabels)) {
    assert.match(merchant, new RegExp('\\[merchantLabels\\.' + route + ', '));
  }
  for (const label of ['插件市场', '资料库', '最近任务', 'AI 加油站', '设置与诊断', '去邀约']) {
    assert.ok(!markup.includes('>' + label + '<'), label);
  }
  assert.doesNotMatch(merchant, /['"](?:前台功能|任务与模型用量|企业知识库|专家与技能|功能管理)['"]/);
});
