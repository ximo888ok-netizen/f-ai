import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { registerStudio, studioPublicFiles } from '../src/studio.js';

test('user-only desktop serves product video and omits unshipped administration assets', async t => {
  const app = Fastify();
  t.after(() => app.close());
  registerStudio(app, false, false, { uiScope: 'user' });
  for (const url of ['/', '/studio/live-product-video.js', '/studio/live-product-video.css']) {
    assert.equal((await app.inject({ url })).statusCode, 200, url);
  }
  for (const url of ['/merchant', '/platform', '/studio/merchant.js', '/studio/platform-console.js']) {
    assert.equal((await app.inject({ url })).statusCode, 404, url);
  }
});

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
test('customer workbench keeps management entry points out of its account menu and navigation', async t => {
  const app = Fastify();
  t.after(() => app.close());
  registerStudio(app);
  for (const file of studioPublicFiles.filter(f => f === 'ai.html' || (f.endsWith('.js') && !/^(merchant|platform)/.test(f)))) {
    const response = await app.inject({ method:'GET', url:file === 'ai.html' ? '/' : '/studio/' + file });
    assert.equal(response.statusCode,200,file);
    assert.ok(!/["'`]\/(?:merchant|platform(?:-admin)?)(?:[#/?"'`]|$)|id="merchantLink"/.test(response.body), file + ' exposes an admin destination');
  }
  assert.equal((await app.inject({url:'/merchant'})).statusCode,200);
  const accountMenu = await app.inject({ url: '/studio/live-account-menu.js' });
  assert.doesNotMatch(accountMenu.body,/\/(?:merchant|platform)(?:[#/'"]|$)/);
  for (const url of ['/', '/studio/live-account-menu.js', '/studio/live-settings.js']) {
    const response = await app.inject({url});
    assert.doesNotMatch(response.body, /data-account-admin|adminEntry\(|href=["']#admin/);
  }
  assert.equal((await app.inject({url:'/studio/admin-demo.js'})).statusCode,404);
});

test('menus cover every business route with bounded categories, labels and link groups', async () => {
  const { workbenchMenu, platformMenu, workbenchTab } =
    await import('../../前端设计审查/studio-menus.js');
  const { workbenchRoute } = await import('../../前端设计审查/studio-sections.js');
  const { studioRoutes, merchantRoutes } = await import('../test-support/studio-routes.js');
  const routes = menu => Object.values(menu).flat(2).map(([route]) => route);
  for (const menu of [workbenchMenu, platformMenu]) {
    assert.ok(Object.keys(menu).length <= 3);
    assert.ok(menu.work.flat().length <= 2);
    assert.equal(new Set(routes(menu)).size, routes(menu).length);
    for (const group of Object.values(menu).flat()) {
      assert.ok(group.length <= 6);
      for (const [, label] of group) assert.match(label, /^.{2,6}$/u);
    }
  }
  const member = routes(workbenchMenu);
  for (const name of studioRoutes) {
    const [page, ...args] = workbenchRoute(name).split('/');
    assert.ok(member.includes(workbenchTab(page, args)) || ['account', 'team', 'manager', 'settings', 'admin'].includes(page), name);
  }
  const {merchantGroups}=await import('../../前端设计审查/merchant-navigation.js');
  assert.deepEqual([...merchantGroups.flatMap(([,ids])=>ids),'workbench'].sort(),[...merchantRoutes].sort());
  assert.deepEqual(routes(platformMenu), ['overview', 'customers', 'accounts']);
  assert.equal(merchantGroups.length,7);
});
