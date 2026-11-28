import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { createFirstWorkspaceOwner } from './auth.js';
import { migrate, postgres } from './db.js';
import { assertControlDatabase } from './workspace-database.js';

async function readPassword() {
  if (!process.stdin.isTTY) return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  const output = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const controller = new AbortController();
  prompt.once('SIGINT', () => controller.abort());
  try {
    process.stderr.write('Password (hidden): ');
    const password = await prompt.question('', { signal: controller.signal });
    process.stderr.write('\nConfirm password (hidden): ');
    if (password !== await prompt.question('', { signal: controller.signal })) {
      throw new Error('Passwords do not match');
    }
    return password;
  } finally {
    prompt.close();
    process.stderr.write('\n');
  }
}

async function run() {
  const { values } = parseArgs({ options: {
    username: { type: 'string' }, email: { type: 'string' }, workspace: { type: 'string' },
    credits: { type: 'string', default: '0' }, local: { type: 'boolean' },
  } });
  if (!values.username || !values.email || !values.workspace || !/^\d{1,7}$/.test(values.credits)) {
    throw new Error('Usage: npm run create-account -- --username <name> --email <email> --workspace <name> [--credits <amount>] [--local]');
  }
  try { loadEnvFile(values.local ? '.env.preview.local' : '.env'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  const password = await readPassword();
  let db;
  if (values.local) {
    const stateDir = process.env.FAI_DESKTOP_STATE_DIR;
    if (!stateDir || !isAbsolute(stateDir)) {
      throw new Error('Set FAI_DESKTOP_STATE_DIR to an absolute path for persistent local data');
    }
    await mkdir(stateDir, { recursive: true });
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite(join(stateDir, 'database'));
  } else {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    db = postgres(process.env.DATABASE_URL);
  }
  try {
    await migrate(db);
    await assertControlDatabase(db);
    const result = await createFirstWorkspaceOwner(db, {
      username: values.username, email: values.email, workspaceName: values.workspace,
      initialCredits: Number(values.credits), password,
    });
    console.log(JSON.stringify(result));
  } finally {
    await db.close();
  }
}

try {
  await run();
} catch (error) {
  console.error(error.statusCode || !error.code ? error.message : 'Account setup failed (' + error.code + ')');
  process.exitCode = 1;
}
