import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import pg from 'pg';

// Run from backend/ against the temporary local QA cluster. Never pass the
// maintenance database to a suite, including when provisioning is interrupted.
const suite = process.argv[2];
assert.match(suite ?? '', /^test\/[a-z0-9-]+\.test\.js$/);
const adminUrl = new URL(process.env.FAI_QA_PG_ADMIN_URL);
assert.equal(adminUrl.hostname, '127.0.0.1');
assert.equal(adminUrl.pathname, '/postgres');
const expectedDir = await realpath(process.env.FAI_QA_PG_DATA);
const client = new pg.Client({ connectionString: adminUrl.href });
const prefix = 'regression_' + randomBytes(12).toString('hex');
const names = new Map([
  ['FAI_TEST_DATABASE_URL', prefix + '_suite'],
  ['FAI_TEST_CUTOVER_CONTROL_URL', prefix + '_control'],
  ['FAI_TEST_DEDICATED_DATABASE_URL', prefix + '_tenant'],
]);
const created = new Map();
const env = { ...process.env };
delete env.FAI_QA_PG_ADMIN_URL;
delete env.FAI_QA_PG_DATA;

await client.connect();
try {
  const serverDir = (await client.query('SHOW data_directory')).rows[0].data_directory;
  assert.equal(relative(expectedDir, await realpath(serverDir)), '', 'Unexpected QA cluster data directory');
  for (const [key, name] of names) {
    await client.query('CREATE DATABASE ' + name);
    const { rows } = await client.query('SELECT oid FROM pg_database WHERE datname=$1', [name]);
    created.set(name, rows[0].oid);
    env[key] = new URL('/' + name, adminUrl).href;
  }
  const child = spawn(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', suite],
    { env, stdio: 'inherit', windowsHide: true });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => resolve(code ?? 1));
  });
} finally {
  try {
    for (const [name, oid] of created) {
      const match = await client.query('SELECT 1 FROM pg_database WHERE oid=$1 AND datname=$2', [oid, name]);
      assert.equal(match.rowCount, 1, 'Temporary suite database identity changed');
      await client.query('DROP DATABASE ' + name);
    }
  } finally {
    await client.end();
  }
}
