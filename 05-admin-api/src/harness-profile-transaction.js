import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { ApiError } from './http.js';

const generation = /^\.fai-web-[a-f0-9-]{36}$/;
const previousName = '.fai-web-previous';
const nextName = '.fai-web-next';
const busy = () => new ApiError(409, 'HARNESS_BUSY', '该工作区的插件操作正在执行。');
const pending = new Set();
async function info(path) {
  try { return await lstat(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function discard(path) {
  await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 });
}

async function currentGeneration(live) {
  if (!(await info(live))?.isSymbolicLink()) return null;
  const target = await realpath(live);
  if (dirname(target) !== await realpath(dirname(live)) || !generation.test(basename(target))) {
    throw new ApiError(409,'HARNESS_PROFILE_CHANGED','工作区插件目录指向了其他位置。请先核对本地 profile。');
  }
  return basename(target);
}

export async function readableHarnessProfile(home) {
  const profiles = join(home, 'profiles'), live = join(profiles, 'web');
  const source = await info(live) ? live : join(profiles, previousName);
  if (!await info(source)) return live;
  await currentGeneration(source);
  return realpath(source);
}

// The transaction lock is outside the profile alias. The official manifest lock also excludes
// an independently invoked Harness package operation while we snapshot and switch the profile.
export async function withHarnessProfile(home, withFileLock, operation) {
  if (pending.has(home)) throw busy();
  pending.add(home);
  const profiles = join(home, 'profiles'), live = join(profiles, 'web'), previous = join(profiles, previousName);
  try {
    await mkdir(profiles, { recursive: true });
    return await withFileLock(join(profiles, '.fai-web-transaction'), async () => {
      if (await info(previous)) {
        if (!await info(live)) await rename(previous, live);
        else if (await currentGeneration(live)) await discard(previous);
        else throw new ApiError(409,'HARNESS_PROFILE_CHANGED','插件目录在切换期间被替换。已保留上一版以供恢复。');
      }
      await mkdir(live, { recursive: true });
      const current = await currentGeneration(live);
      return withFileLock(join(live, 'package.json'), async () => {
        for (const name of await readdir(profiles)) {
          if (name === nextName) await discard(join(profiles, name));
          else if (generation.test(name) && name !== current) await discard(join(profiles, name)).catch(()=>{});
        }
        return operation(live);
      }, { waitMs: 0 });
    }, { waitMs: 0 });
  } catch (error) {
    if (error.message?.startsWith('atomic-write: timed out waiting for the writer lock')) throw busy();
    throw error;
  } finally { pending.delete(home); }
}

export async function stageHarnessProfile(live, operation) {
  const profiles = dirname(live), stage = join(profiles, '.fai-web-' + randomUUID());
  const next = join(profiles, nextName), previous = join(profiles, previousName);
  // A sibling directory keeps pnpm's relative link: dependencies valid. pnpm creates a fresh
  // module tree at its final physical path, including Windows junctions and generated bin scripts.
  await mkdir(stage);
  let published = false;
  try {
    for (const name of await readdir(live)) {
      if (name === 'node_modules' || name === 'package.json.lock' || name.startsWith('package.json.lock.takeover-')) continue;
      await cp(join(live, name), join(stage, name), { recursive: true, verbatimSymlinks: true });
    }
    const result = await operation(stage);
    await symlink(stage, next, process.platform === 'win32' ? 'junction' : 'dir');
    // Transfer the held manifest lock to the new alias. Its normal release unlinks this file.
    await writeFile(join(stage, 'package.json.lock'), process.pid + '\n', { flag: 'wx', mode: 0o600 });
    await rename(live, previous);
    try { await rename(next, live); }
    catch (error) { await rename(previous, live); throw error; }
    published = true;
    // Crash recovery distinguishes a published successor (both names exist) from a switch
    // interrupted before publication (only "previous" exists). Old generations retire next time.
    return result;
  } finally {
    if (!published) {
      await rm(next, { force: true }).catch(()=>{});
      await discard(stage).catch(()=>{});
    }
  }
}
