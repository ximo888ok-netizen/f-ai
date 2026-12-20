import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { backupDatabases, restoreDatabases } from './database-archive.js';

const ivBytes = 12, tagBytes = 16, overhead = ivBytes + tagBytes;
const maxManifest = 1024 * 1024;
const marker = 'f-ai.offsite.v1\n';
const invalid = () => new Error('Offsite archive unavailable or integrity check failed');
const dataName = index => 'part-' + index + '.enc';
const manifestName = 'manifest.enc';
const binding = (id, name) => Buffer.from(JSON.stringify(['f-ai.offsite', 1, id, name]));

async function directory(path) {
  if (!isAbsolute(path) || !(await lstat(path)).isDirectory()) throw invalid();
  return realpath(path);
}

async function configuration(id, env) {
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(id)) throw invalid();
  const input = env.FAI_OFFSITE_BACKUP_KEY;
  if (!input || input.length !== 44) throw invalid();
  const key = Buffer.from(input, 'base64');
  if (key.length !== 32 || key.toString('base64') !== input ||
      [env.FAI_MODEL_SECRET_KEY, env.FAI_SHOP_GRANT_KEY, env.FAI_MERCHANT_MODEL_KEY]
        .some(value => value === input || value?.toLowerCase() === key.toString('hex'))) throw invalid();
  const root = await directory(env.FAI_OFFSITE_BACKUP_DIR || '');
  const volumeId = env.FAI_OFFSITE_VOLUME_ID;
  if (volumeId !== undefined) {
    const volume = join(root, '.fai-volume');
    const stat = await lstat(volume);
    if (!volumeId.trim() || !stat.isFile() || stat.size > 256 ||
        (await readFile(volume, 'utf8')).trim() !== volumeId) throw invalid();
  }
  return { id, root, path: join(root, id), key };
}

// Plaintext may only be staged locally, in a private, disposable directory.
// The operator should put TMPDIR/TEMP on encrypted local storage.
async function staged(config, operation) {
  const scratch = await realpath(tmpdir());
  const rel = relative(config.root, scratch);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw invalid();
  const path = await mkdtemp(join(scratch, 'fai-drill-'));
  try { return await operation(join(path, 'archive')); }
  finally { await rm(path, { recursive: true, force: true, maxRetries: 3 }); }
}

function validate(manifest) {
  if (manifest?.version !== 1 || !Number.isFinite(Date.parse(manifest.createdAt)) ||
      !Array.isArray(manifest.archives) || !manifest.archives.length) throw invalid();
  const names = new Set();
  for (const [i, entry] of manifest.archives.entries()) {
    if (i === 0 ? entry.name !== 'control' || entry.file !== 'control.dump'
      : !/^tenant:[a-z][a-z0-9_-]{0,63}$/.test(entry.name) || entry.file !== 'tenant-' + entry.name.slice(7) + '.dump') throw invalid();
    if (names.has(entry.file.toLowerCase()) || !Number.isSafeInteger(entry.size) || entry.size <= 0 ||
        !/^[a-f0-9]{64}$/.test(entry.sha256) || !Array.isArray(entry.migrations) || !entry.migrations.length ||
        !entry.migrations.every(m => typeof m === 'string' && /^\d+_[a-z0-9_-]+\.sql$/i.test(m))) throw invalid();
    names.add(entry.file.toLowerCase());
  }
  return manifest;
}

async function seal(config, name, source) {
  const iv = randomBytes(ivBytes);
  const cipher = createCipheriv('aes-256-gcm', config.key, iv, { authTagLength: tagBytes });
  cipher.setAAD(binding(config.id, name));
  await pipeline(source, async function* (chunks) {
    yield iv;
    for await (const chunk of chunks) yield cipher.update(chunk);
    yield cipher.final();
    yield cipher.getAuthTag();
  }, createWriteStream(join(config.path, name), { flags: 'wx', mode: 0o600, flush: true }));
}

// Read the prefix and tag via the same file handle used to stream the payload.
// The only plaintext buffers retained in memory belong to the bounded manifest.
async function unseal(config, name, entry, destination) {
  const file = join(config.path, name);
  if (!(await lstat(file)).isFile()) throw invalid();
  const handle = await open(file, 'r');
  try {
    const info = await handle.stat();
    const size = info.size - overhead;
    if (!info.isFile() || size <= 0 || (entry ? size !== entry.size : size > maxManifest)) throw invalid();
    const iv = Buffer.alloc(ivBytes), tag = Buffer.alloc(tagBytes);
    if ((await handle.read(iv, 0, ivBytes, 0)).bytesRead !== ivBytes ||
        (await handle.read(tag, 0, tagBytes, info.size - tagBytes)).bytesRead !== tagBytes) throw invalid();
    const decipher = createDecipheriv('aes-256-gcm', config.key, iv, { authTagLength: tagBytes });
    decipher.setAAD(binding(config.id, name));
    decipher.setAuthTag(tag);
    const hash = createHash('sha256'), chunks = [];
    const source = handle.createReadStream({ start: ivBytes, end: info.size - tagBytes - 1, autoClose: false });
    await pipeline(source, decipher, async function* (plaintext) {
      for await (const chunk of plaintext) {
        hash.update(chunk);
        if (!entry) chunks.push(chunk);
        if (destination) yield chunk;
      }
    }, destination ? createWriteStream(destination, { flags: 'wx', mode: 0o600 }) : async function (discard) {
      for await (const _ of discard) { /* authentication and checksum only */ }
    });
    if (entry && hash.digest('hex') !== entry.sha256) throw invalid();
    if (!entry) return validate(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw invalid();
  } finally { await handle.close(); }
}

async function inspect(config, destination, publishing = false) {
  if (await directory(config.path) !== config.path) throw invalid();
  if (!publishing) {
    const ready = join(config.path, 'complete');
    const info = await lstat(ready);
    if (!info.isFile() || info.size !== marker.length || await readFile(ready, 'utf8') !== marker) throw invalid();
  }
  const manifest = await unseal(config, manifestName);
  if ((await readdir(config.path)).length !== manifest.archives.length + (publishing ? 1 : 2)) throw invalid();
  if (destination) await mkdir(destination, { mode: 0o700 });
  for (const [index, entry] of manifest.archives.entries()) {
    await unseal(config, dataName(index), entry, destination && join(destination, entry.file));
  }
  // Never call pg_restore until all the authentication tags and hashes match.
  if (destination) await writeFile(join(destination, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600, flag: 'wx' });
  return { id: config.id, verified: true, databases: manifest.archives.length, createdAt: manifest.createdAt };
}

async function publish(config, source) {
  if (!(await lstat(source)).isDirectory()) throw invalid();
  const descriptor = join(source, 'manifest.json');
  const info = await lstat(descriptor);
  if (!info.isFile() || info.size > maxManifest) throw invalid();
  const data = await readFile(descriptor);
  const manifest = validate(JSON.parse(data.toString('utf8')));
  for (const [index, entry] of manifest.archives.entries()) {
    const file = join(source, entry.file);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size !== entry.size) throw invalid();
    await seal(config, dataName(index), createReadStream(file));
  }
  await seal(config, manifestName, [data]);
  const verified = await inspect(config, undefined, true);
  await writeFile(join(config.path, 'complete'), marker, { mode: 0o600, flag: 'wx', flush: true });
  return verified;
}

// mkdir without recursive mode reserves each ID exclusively. Never clean up an
// external path on error. An incomplete directory cannot be used for restore.
export async function backupOffsite(settings, id, env) {
  const config = await configuration(id, env);
  await mkdir(config.path, { mode: 0o700 });
  return staged(config, async source => {
    await backupDatabases(settings, source, env.FAI_PG_BIN);
    return publish(config, source);
  });
}

export async function sealOffsiteArchive(source, id, env) {
  const config = await configuration(id, env);
  await mkdir(config.path, { mode: 0o700 });
  return publish(config, source);
}

export async function verifyOffsite(id, env) {
  return inspect(await configuration(id, env));
}

export async function restoreOffsite(settings, id, env) {
  const config = await configuration(id, env);
  return staged(config, async destination => {
    const proof = await inspect(config, destination);
    const result = await restoreDatabases(settings, destination, env.FAI_PG_BIN);
    return { ...proof, ...result };
  });
}
