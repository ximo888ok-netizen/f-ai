import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate } from '../src/db.js';
import { cutoverWorkspace } from '../src/workspace-cutover.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';

const desk = '/v1/merchant/draft-reviews';
const studio = '/v1/studio/pinduoduo-drafts';

async function fixture(t, dedicated = false) {
  const db = new PGlite();
  const target = dedicated ? new PGlite() : null;
  let app;
  t.after(async () => { await app?.close(); await target?.close(); await db.close(); });
  await migrate(db);
  if (target) await migrate(target);
  app = await buildAuthTestApp({ db, dedicatedDatabases: target ? new Map([['store', target]]) : new Map() });
  function request(method, url, session, payload) {
    return app.inject({ method, url, payload, headers: session ? {
      authorization: 'Bearer ' + session.token, 'x-workspace-id': session.workspace,
    } : {} });
  }
  async function send(method, url, status, session, payload) {
    const response = await request(method, url, session, payload);
    assert.equal(response.statusCode, status, response.body);
    return response.json();
  }
  async function register(name, type = 'personal') {
    const session = await send('POST', '/v1/auth/register', 201, null, await registrationPayload(app, {
      email: name + '@example.test', displayName: name, password: 'draft-review-test-password', workspaceName: name, type,
    }));
    return { ...session, workspace: session.workspaces[0].id };
  }
  async function join(owner, participant, role = 'member') {
    const { token } = await send('POST', '/v1/invitations', 201, owner, { email: participant.account.email, role });
    await send('POST', '/v1/invitations/accept', 200, participant, { token });
    return { ...participant, workspace: owner.workspace };
  }
  async function saveDraft(member) {
    const image = await send('POST', '/v1/assets', 201, member, { name: 'cover.png', mediaType: 'image/png',
      source: 'fixture', purpose: 'draft', dataBase64: 'iVBORw0KGgo=' });
    const url = studio + '/' + randomUUID();
    const input = { title: '春款薄外套', category: '服装', description: '面料为纯棉', specification: '米色', sku: 'COAT-01',
      priceMinor: 15900, stock: 0, images: [{ role: 'main', assetId: image.id }],
      variants: [{ specification: '深蓝', sku: 'COAT-02', priceMinor: 16900, stock: 3, assetId: image.id }] };
    const saved = await send('PUT', url, 200, member, { ...input, revision: 0 });
    return { saved, input, url, reviews: url + '/reviews', image };
  }
  return { db, target, request, send, register, join, saveDraft };
}

test('only an owner of a saved enterprise draft can submit its revision; merchants see only explicit snapshots', async t => {
  const { send, register, join, saveDraft } = await fixture(t);
  const owner = await register('buyer', 'enterprise');
  const otherOwner = await register('other-team', 'enterprise');
  const person = await register('operator');
  const member = await join(owner, person);
  const peer = await join(owner, otherOwner);
  const { saved, input, url, reviews, image } = await saveDraft(member);
  const personal = await saveDraft(person);
  await send('GET', personal.reviews, 403, person);
  await send('POST', personal.reviews, 403, person, { revision: 1 });
  await send('POST', reviews, 404, owner, { revision: 1 });
  await send('GET', reviews, 404, peer);
  await send('GET', desk, 403, member);
  await send('GET', '/v1/assets/' + image.id + '/content', 404, owner);
  assert.deepEqual((await send('GET', desk, 200, owner)).items, []);
  assert.deepEqual((await send('GET', reviews, 200, member)).items, []);
  const updated = await send('PUT', url, 200, member, { ...input, title: '深春款薄外套', revision: saved.revision });
  assert.equal((await send('POST', reviews, 409, member, { revision: saved.revision })).error.code, 'DRAFT_CHANGED');
  const submitted = await send('POST', reviews, 200, member, { revision: updated.revision });
  assert.equal(submitted.status, 'pending');
  assert.equal(submitted.submittedBy, member.account.id);
  assert.deepEqual(submitted.snapshot, { title: '深春款薄外套', category: '服装', description: '面料为纯棉',
    specification: '米色', sku: 'COAT-01', priceMinor: 15900, stock: 0,
    variants: [{ specification: '深蓝', sku: 'COAT-02', priceMinor: 16900, stock: 3 }] });
  await send('PUT', url, 200, member, { ...input, title: '最新款薄外套', revision: updated.revision });
  assert.deepEqual(await send('POST', reviews, 200, member, { revision: updated.revision }), submitted);
  assert.deepEqual((await send('GET', desk + '?status=pending', 200, owner)).items, [submitted]);
  assert.deepEqual((await send('GET', desk, 200, otherOwner)).items, []);
  await send('GET', desk + '/' + submitted.id, 404, otherOwner);
  await send('PATCH', desk + '/' + submitted.id, 404, otherOwner, { status: 'approved' });
  await send('PATCH', desk + '/' + submitted.id, 403, member, { status: 'approved' });
  await send('GET', url, 404, owner);
  const history = (await send('GET', '/v1/merchant/audit-events?action=draft-review.submitted', 200, owner)).items;
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].detail, { draftId: saved.id, revision: updated.revision });
});

test('concurrent submissions and decisions converge, and reviewed history travels with a dedicated workspace', async t => {
  const { db, target, request, send, register, join, saveDraft } = await fixture(t, true);
  const owner = await register('buyer', 'enterprise');
  const admin = await join(owner, await register('reviewer'), 'admin');
  const member = await join(owner, await register('operator'));
  const { input, url, reviews } = await saveDraft(member);
  const [initial, repeated] = await Promise.all([1, 2].map(() => send('POST', reviews, 200, member, { revision: 1 })));
  assert.deepEqual(initial, repeated);
  const review = desk + '/' + initial.id;
  await send('PATCH', review, 400, admin, { status: 'returned', reason: ' ' });
  const votes = await Promise.all([
    request('PATCH', review, admin, { status: 'returned', reason: ' 请核对标价 ' }),
    request('PATCH', review, owner, { status: 'approved' }),
  ]);
  assert.deepEqual(votes.map(result => result.statusCode).sort(), [200, 409]);
  const returned = votes[0].statusCode === 200;
  const final = votes[returned ? 0 : 1].json();
  assert.equal(final.status, returned ? 'returned' : 'approved');
  assert.equal(final.reviewedBy, (returned ? admin : owner).account.id);
  assert.equal(final.reason, returned ? '请核对标价' : null);
  assert.ok(final.reviewedAt);
  assert.deepEqual(await send('PATCH', review, 200, returned ? admin : owner,
    returned ? { status: 'returned', reason: '请核对标价' } : { status: 'approved' }), final);
  assert.deepEqual((await send('GET', reviews, 200, member)).items, [final]);
  assert.deepEqual(await send('POST', reviews, 200, member, { revision: 1 }), final);
  const events = (await send('GET', '/v1/merchant/audit-events?targetId=' + initial.id, 200, owner)).items;
  assert.deepEqual(events.map(event => event.action), ['draft-review.' + final.status, 'draft-review.submitted']);

  await cutoverWorkspace(db, target, owner.workspace, 'store');
  assert.deepEqual(await send('GET', review, 200, admin), final);
  assert.deepEqual((await send('GET', reviews, 200, member)).items, [final]);
  assert.deepEqual((await send('GET', '/v1/merchant/audit-events?targetId=' + initial.id, 200, owner)).items, events);
  await send('PUT', url, 200, member, { ...input, priceMinor: 17900, revision: 1 });
  const next = await send('POST', reviews, 200, member, { revision: 2 });
  assert.notEqual(next.id, initial.id);
  assert.equal(next.snapshot.priceMinor, 17900);
  assert.deepEqual((await send('GET', reviews, 200, member)).items, [next, final]);
});
