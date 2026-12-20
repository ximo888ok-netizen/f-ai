import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { restoreOffsite, sealOffsiteArchive, verifyOffsite } from '../src/offsite-backup.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'fai-test-backup-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(root, 'test-only'), mount = join(root, 'volume');
  await mkdir(source);
  await mkdir(mount);
  const env = {
    FAI_OFFSITE_BACKUP_DIR: mount, FAI_OFFSITE_BACKUP_KEY: randomBytes(32).toString('base64'), FAI_OFFSITE_VOLUME_ID: 'fixture',
  };
  await writeFile(join(mount, '.fai-volume'), 'fixture\n');
  const archives = [];
  for (const [name, file] of [['control', 'control.dump'], ['tenant:qa','tenant-qa.dump']]) {
    const data = Buffer.concat([Buffer.from('synthetic-private-marker-' + name), randomBytes(196605)]);
    await writeFile(join(source, file), data);
    archives.push({ name, file, migrations: ['001_platform.sql'], size: data.length,
      sha256: createHash('sha256').update(data).digest('hex') });
  }
  const manifest = { version: 1, createdAt: new Date().toISOString(), archives };
  await writeFile(join(source, 'manifest.json'), JSON.stringify(manifest));
  return { source, mount, env, manifest };
}

test('authorized offsite backup is sealed and verified, concurrent IDs cannot overwrite', async t => {
  const { source, mount, env, manifest } = await fixture(t);
  const seal = () => sealOffsiteArchive(source, 'day-1', env);
  const attempts = await Promise.allSettled([seal(), seal()]);
  assert.equal(attempts.filter(s => s.status === 'fulfilled').length, 1);
  const proof = { id: 'day-1', verified: true, databases: 2, createdAt: manifest.createdAt };
  assert.deepEqual(attempts.find(s => s.status === 'fulfilled').value, proof);
  assert.deepEqual(await verifyOffsite('day-1', env), proof);
  const folder = join(mount, 'day-1');
  assert.deepEqual((await readdir(folder)).sort(), ['complete', 'manifest.enc', 'part-0.enc', 'part-1.enc']);
  for (const file of await readdir(folder)) {
    const contents = await readFile(join(folder, file));
    for (const secret of ['synthetic-private-marker', 'tenant-qa.dump', '001_platform.sql', env.FAI_OFFSITE_BACKUP_KEY]) {
      assert.equal(contents.includes(secret), false);
    }
  }
  await cp(folder, join(mount, 'other'), { recursive: true });
  await assert.rejects(verifyOffsite('other', env), /integrity/);
  await assert.rejects(verifyOffsite('day-1', { ...env, FAI_OFFSITE_BACKUP_KEY: randomBytes(32).toString('base64') }), /integrity/);
  await assert.rejects(verifyOffsite('day-1', { ...env, FAI_OFFSITE_VOLUME_ID: 'unexpected' }), /integrity/);
  await assert.rejects(verifyOffsite('day-1', { ...env, FAI_MERCHANT_MODEL_KEY: env.FAI_OFFSITE_BACKUP_KEY }), /integrity/);
  await assert.rejects(verifyOffsite('../day-1', env), /integrity/);
  await assert.rejects(sealOffsiteArchive(source, 'local', { ...env, FAI_OFFSITE_BACKUP_DIR: 'relative' }));
  await assert.rejects(sealOffsiteArchive(source, 'nokey', { ...env, FAI_OFFSITE_BACKUP_KEY: '' }));
});

test('tamper, truncation and incomplete publication fail before any database or PostgreSQL operation', async t => {
  const { source, mount, env } = await fixture(t);
  const id = 'drill';
  await sealOffsiteArchive(source, id, env);
  const folder = join(mount, id);
  for (const file of ['manifest.enc', 'part-1.enc']) {
    const target = join(folder, file);
    const original = await readFile(target);
    const changed = Buffer.from(original);
    changed[17] ^= 1;
    for (const bad of [changed, original.subarray(0, -3)]) {
      await writeFile(target, bad);
      await assert.rejects(verifyOffsite(id, env), /integrity/);
      // Missing database and client-tool settings would produce a different
      // error if a premature pg_restore call were attempted.
      await assert.rejects(restoreOffsite({}, id, env), /integrity/);
    }
    await writeFile(target, original);
  }
  await unlink(join(folder, 'complete'));
  await assert.rejects(verifyOffsite(id, env));
  await writeFile(join(source, 'control.dump'), randomBytes((await readFile(join(source, 'control.dump'))).length));
  await assert.rejects(sealOffsiteArchive(source, 'bad-source', env), /integrity/);
  assert.equal((await readdir(join(mount, 'bad-source'))).includes('complete'), false);
});
