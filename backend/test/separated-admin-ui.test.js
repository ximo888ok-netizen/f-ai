import assert from 'node:assert/strict';
import test from 'node:test';
import { membersPage } from '../../04-admin-web/studio/merchant-team.js';
import { applyCrossAppLinks } from '../../04-admin-web/studio/merchant-ui.js';
import { feedbackPage } from '../../04-admin-web/studio/merchant-feedback.js';
import { overviewPage } from '../../04-admin-web/studio/merchant-workspace.js';

test('merchant invitations target the configured user workbench origin', async t => {
  const previousLocation = globalThis.location;
  const previousConfig = globalThis.__FAI_CONFIG__;
  t.after(() => {
    globalThis.location = previousLocation;
    globalThis.__FAI_CONFIG__ = previousConfig;
  });
  const token = 'a'.repeat(43);
  globalThis.location = new URL('https://admin.example.test/merchant');
  globalThis.__FAI_CONFIG__ = { workbenchUrl: 'https://app.example.test/' };
  const ctx = {
    state: { filters: {}, invitation: { token, expiresAt: '2026-12-08T00:00:00.000Z' } },
    args: [], workspace: { role: 'owner' },
    api: async () => ({ items: [] }), click() {}, form() {},
    html: content => assert.ok(content.includes('https://app.example.test/#team/' + token)),
  };
  await membersPage(ctx);
});

test('both admin shells write a return link to the user workbench home', t => {
  const previousLocation = globalThis.location;
  const previousConfig = globalThis.__FAI_CONFIG__;
  const previousDocument = globalThis.document;
  t.after(() => {
    globalThis.location = previousLocation;
    globalThis.__FAI_CONFIG__ = previousConfig;
    globalThis.document = previousDocument;
  });
  const link = { href: '/#home' };
  globalThis.location = new URL('https://admin.example.test/platform');
  globalThis.__FAI_CONFIG__ = { workbenchUrl: '/workbench' };
  globalThis.document = { querySelectorAll: selector => selector === 'a[href="/#home"]' ? [link] : [] };
  applyCrossAppLinks();
  assert.equal(link.href, 'https://admin.example.test/workbench#home');
});

test('merchant overview preserves true zero and identifies an unavailable customer-service read', async () => {
  const ctx = {
    workspace: { id: 'workspace', role: 'owner', name: '商家工作区' }, account: { id: 'owner' },
    active: () => true, click() {},
    async api(url) {
      if (url === '/v1/admin/workspace/overview') return { totals: { users: 1, credits: 0 }, trend: [] };
      if (url === '/v1/cs/summary') throw Object.assign(new Error('unavailable'), { status: 503 });
      return { items: [] };
    },
    html(content) {
      assert.match(content, /共 0 家/);
      assert.match(content, /AI 客服实时接待<\/strong><p[^>]*>暂时无法读取/);
      assert.doesNotMatch(content, /待人工 0/);
    },
  };
  await overviewPage(ctx);
});

test('merchant feedback loads only the selected shared record evidence', async t => {
  const previousDocument = globalThis.document;
  const target = { hidden: true, dataset: {} };
  const attributes = new Map();
  const button = { setAttribute: (key, value) => attributes.set(key, value) };
  const filter = {};
  globalThis.document = { querySelector: () => filter, getElementById: () => target };
  t.after(() => { globalThis.document = previousDocument; });
  const requests = [];
  const clicks = new Map();
  let evidenceReads = 0;
  const ctx = {
    args: [], state: {}, active: () => true, form() {},
    click: (name, callback) => clicks.set(name, callback),
    async api(url) {
      requests.push(url);
      if (url.endsWith('/evidence')) {
        evidenceReads++;
        if (evidenceReads === 1) throw Object.assign(new Error('temporary failure'), { status: 503 });
        return { diagnostic: { service: 'ok', database: 'ready' }, screenshots: ['YWJj'] };
      }
      return { items: [
        { id: 'shared-with-evidence', memberId: 'sender', category: 'issue', message: '需要核对附件', screenshotCount: 1, hasDiagnostic: true },
        { id: 'shared-text', memberId: 'sender', category: 'issue', message: '文字反馈', screenshotCount: 0, hasDiagnostic: false },
      ], hasMore: false };
    },
    html(content) {
      assert.equal((content.match(/data-feedback-evidence=/g) || []).length, 1);
    },
  };
  await feedbackPage(ctx);
  assert.equal(requests.length, 1);
  await clicks.get('feedback-evidence')('0', button);
  assert.equal(requests[1], '/v1/merchant/feedback/sender/shared-with-evidence/evidence');
  assert.match(target.textContent, /附件与诊断读取失败/);
  assert.equal(button.textContent, '重试读取附件与诊断');
  await clicks.get('feedback-evidence')('0', button);
  assert.equal(requests[2], requests[1]);
  assert.equal(attributes.get('aria-expanded'), 'true');
  assert.match(target.innerHTML, /服务可用 · 数据库就绪/);
  assert.match(target.innerHTML, /data:image\/jpeg;base64,YWJj/);
  await clicks.get('feedback-evidence')('0', button);
  assert.equal(attributes.get('aria-expanded'), 'false');
  assert.equal(target.hidden, true);
  assert.equal(evidenceReads, 2);
});
