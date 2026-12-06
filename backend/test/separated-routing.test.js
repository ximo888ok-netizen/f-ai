import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { resolveApiUrl as customer } from '../../02-user-web/studio/studio-session.js';
import { resolveApiUrl as backoffice } from '../../04-admin-web/studio/studio-session.js';
import { resolveApiUrl as desktop } from '../../01-desktop-client/前端设计审查/studio-session.js';
import { findStudioFeature } from '../../04-admin-web/studio/studio-feature-directory.js';

const gateways = await Promise.all(['02-user-web', '04-admin-web'].map(async directory => {
  const config = await readFile(new URL('../../' + directory + '/nginx.conf', import.meta.url), 'utf8');
  const routes = [...config.matchAll(/location (~ |= )?([^\s]+) \{\s*proxy_pass \$\{(ADMIN|USER)_API_UPSTREAM\};/g)];
  return { config, routes };
}));

function gatewayOwner(routes, url) {
  const path = url.split('?')[0];
  const route = routes.find(([, modifier, pattern]) => modifier === '= ' && path === pattern)
    ?? routes.find(([, modifier, pattern]) => modifier === '~ ' && new RegExp(pattern).test(path))
    ?? routes.find(([, modifier, pattern]) => !modifier && path.startsWith(pattern));
  return route?.[3];
}

const origins = { apiBaseUrl: 'https://user-api.example.test', adminApiBaseUrl: 'https://admin-api.example.test' };

function useSeparateOrigins(t) {
  const previous = globalThis.__FAI_CONFIG__;
  t.after(() => { globalThis.__FAI_CONFIG__ = previous; });
  globalThis.__FAI_CONFIG__ = origins;
}

test('both web gateways and separate API URLs use the same dispatch rules', t => {
  useSeparateOrigins(t);
  const paths = [
    ['/v1/auth/login', true], ['/v1/auth/mobile-access', true], ['/v1/projects', true],
    ['/v1/projects/a/members/b', true], ['/v1/feedback?limit=20', true], ['/v1/merchant/feedback/a/b/reply', true],
    ['/v1/diagnostics', true], ['/v1/diagnostics/queue', true], ['/v1/diagnostics/task-events', false],
    ['/v1/studio/pinduoduo-drafts/a/reviews', true], ['/v1/studio/pinduoduo-drafts/a', false],
    ['/v1/platform/overview', true], ['/v1/workspace/database', true],
    ['/v1/credits/membership', false], ['/v1/agent/conversations', false], ['/v1/settings', false],
    ['/v1/projects-old', false], ['/v1/desk-shops', false], ['/v1/tasks/records/batch', false],
  ];
  for (const [path, administrative] of paths) {
    for (const { routes } of gateways) assert.equal(gatewayOwner(routes, path), administrative ? 'ADMIN' : 'USER', path);
    const expected = (administrative ? origins.adminApiBaseUrl : origins.apiBaseUrl) + path;
    for (const resolveApi of [customer, backoffice, desktop]) assert.equal(resolveApi(path), expected);
  }
});

test('each web gateway and direct API checks the API that owns its service status', t => {
  useSeparateOrigins(t);
  const [userGateway, adminGateway] = gateways;
  for (const path of ['/health', '/ready', '/version']) {
    assert.equal(gatewayOwner(userGateway.routes, path), 'USER', path);
    assert.equal(gatewayOwner(adminGateway.routes, path), 'ADMIN', path);
    assert.equal(customer(path), origins.apiBaseUrl + path);
    assert.equal(desktop(path), origins.apiBaseUrl + path);
    assert.equal(backoffice(path), origins.adminApiBaseUrl + path);
  }
});

test('the admin web gateway sends workbench links to the configured user web origin', () => {
  assert.match(gateways[1].config, /location = \/workbench \{\s*return 302 \$\{FAI_WORKBENCH_ORIGIN\}\/;/);
});

test('the back office links private settings back to the owner and limits managed items to shared workflows', () => {
  for (const route of ['devices','profile','personalization','memory','security','conversation']) {
    const item = findStudioFeature('settings/' + route);
    assert.equal(item.ownership, 'personal');
    assert.equal(item.managementRoute, null);
  }
  assert.equal(findStudioFeature('settings/credits').managementRoute, 'credits');
  assert.equal(findStudioFeature('settings/help').ownership, 'submitted');
  assert.equal(findStudioFeature('settings/feedback').managementRoute, 'feedback');
});
