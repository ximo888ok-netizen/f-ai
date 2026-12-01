import assert from 'node:assert/strict';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { migrate, postgres } from '../src/db.js';
import { createProviders } from '../src/providers.js';
import { provisionCredits } from '../src/wallet.js';
import { buildAuthTestApp, registrationPayload } from '../test-support/identity-fixture.js';
import { newImageJob, submitImageJob } from '../../前端设计审查/image-generation/jobs.js';

test('an image submission with a lost response returns its accepted task without another reservation', async t => {
  const db = process.env.FAI_TEST_DATABASE_URL ? postgres(process.env.FAI_TEST_DATABASE_URL) : new PGlite();
  let app;
  t.after(async () => { await app?.close(); await db.close(); });
  await migrate(db);
  const providers = createProviders({
    url: 'https://media.example.test/gateway',
    token: 'isolated-test-token',
    capabilities: ['image.main-image'],
  });
  app = await buildAuthTestApp({ db, providers });
  const registration = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: await registrationPayload(app, {
    email: 'submit-readback@example.test', password: 'submit-readback-test-only', type: 'personal',
  }) });
  assert.equal(registration.statusCode, 201, registration.body);
  const { token, account, workspaces } = registration.json();
  const workspaceId = workspaces[0].id;
  await provisionCredits(db, workspaceId, account.id, 20, 'submission-readback');
  const headers = { authorization: 'Bearer ' + token, 'x-workspace-id': workspaceId };
  const job = newImageJob({ parameters: { prompt: '测试商品主图', ratio: '1:1' } });
  const attempts = [];
  let accepted;
  const ctx = { active: () => true, async api(url, options) {
    const method = options?.method ?? 'GET';
    attempts.push({ method, url });
    const result = await app.inject({ method, url, headers, payload: options?.body });
    if (result.statusCode >= 400) {
      throw Object.assign(Error(result.json().error.message), { status: result.statusCode });
    }
    if (method === 'POST') {
      assert.equal(result.statusCode, 202, result.body);
      accepted = result.json();
      throw Object.assign(Error('Connection closed before receiving task response'), { code: 'STUDIO_OFFLINE' });
    }
    return result.json();
  } };

  const recovered = await submitImageJob(ctx, job, []);
  assert.equal(recovered.id, accepted.id);
  assert.equal(recovered.state, 'queued');
  assert.deepEqual(attempts, [
    { method: 'POST', url: '/v1/tasks' },
    { method: 'GET', url: '/v1/tasks?idempotencyKey=' + job.requestId + '&limit=1' },
  ]);
  const wallet = await app.inject({ method: 'GET', url: '/v1/credits/wallet', headers });
  assert.equal(wallet.statusCode, 200, wallet.body);
  assert.equal(wallet.json().reserved, 3);
  assert.equal(wallet.json().available, 17);
});
