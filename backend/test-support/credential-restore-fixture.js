import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { backupDatabases, restoreDatabases } from '../src/database-archive.js';
import { postgres, row } from '../src/db.js';

// Only the databases successfully created by this suite are teardown targets.
export async function dedicatedRestoreFixture(t) {
  const fixtureUrl = process.env.FAI_TEST_DATABASE_URL;
  if (!fixtureUrl) {
    const db = new PGlite();
    return { db, async restore() {
      const snapshot = await db.dumpDataDir();
      await db.close();
      return new PGlite({loadDataDir:snapshot});
    } };
  }
  const server = postgres(fixtureUrl);
  const suffix = randomBytes(10).toString('hex');
  const created = new Set();
  const folder = await mkdtemp(join(tmpdir(),'fai-credential-backup-'));
  t.after(async () => {
    try {
      for (const name of created) {
        assert.match(name,new RegExp('^cred_(source|restored)_'+suffix+'$'));
        await server.query('DROP DATABASE '+name);
      }
    } finally {
      await server.close();
      await rm(folder,{recursive:true,force:true});
    }
  });
  async function create(purpose) {
    const name = 'cred_'+purpose+'_'+suffix;
    await server.query('CREATE DATABASE '+name);
    created.add(name);
    const url = new URL(fixtureUrl);
    url.pathname = '/'+name;
    return url.href;
  }
  const source = await create('source'), restored = await create('restored');
  const db = postgres(source);
  assert.equal((await row(db,'SELECT current_database() AS name')).name,'cred_source_'+suffix);
  const settings = databaseUrl => ({databaseUrl,dedicatedDatabases:new Map()});
  const bin = process.env.FAI_QA_PG_CLIENT_BIN || process.env.FAI_QA_PG_BIN;
  return { db, async restore() {
    const archive = join(folder,'archive');
    const manifest = await backupDatabases(settings(source),archive,bin);
    assert.ok(manifest.archives[0].migrations.includes('042_merchant_model_credentials.sql'));
    await db.close();
    await restoreDatabases(settings(restored),archive,bin);
    return postgres(restored);
  } };
}
