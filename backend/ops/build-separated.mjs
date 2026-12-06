import { execFileSync } from 'node:child_process';
import { copyFile, lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const packages = ['01-desktop-client', '02-user-web', '03-user-api', '04-admin-web', '05-admin-api'];
const support = ['deploy/separated', 'docker-compose.separated.yml', 'DEPLOY-SEPARATED.md'];
const localArtifact = /(?:^|\/)(?:node_modules|\.git|\.codex-attachments|\.workbuddy|\.env(?!\.example$))(?:[./]|$)/;

function contains(root, path) {
  const subpath = relative(root, path);
  return !isAbsolute(subpath) && subpath !== '..' && !subpath.startsWith('..' + sep);
}

export async function buildSeparatedBundle(targetDir) {
  const out = resolve(targetDir);
  await mkdir(out, { recursive: true });
  const actual = await realpath(out);
  const root = await realpath(repoRoot);
  const managed = [...packages, ...support];
  for (const name of managed) {
    const source = join(root, name), destination = join(actual, name);
    if (contains(source, destination) || contains(destination, source)) {
      throw new Error('The bundle destination overlaps the source checkout');
    }
  }

  const files = execFileSync('git', ['ls-files', '-z', '--', ...managed], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(Boolean);
  if (files.some(file => localArtifact.test(file))) throw new Error('A runtime artifact is tracked in a release directory');
  for (const name of [...packages, 'deploy/separated']) {
    const destination = join(actual, name);
    const parent = await lstat(dirname(destination)).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (parent?.isSymbolicLink() || !contains(actual, destination)) throw new Error('Invalid bundle destination');
    await rm(destination, { recursive: true, force: true });
  }
  for (const file of files) {
    const from = join(root, file), to = join(actual, file);
    if (!(await lstat(from)).isFile() || !contains(root, await realpath(from))) {
      throw new Error('A bundled source must be a regular checkout file: ' + file);
    }
    await mkdir(dirname(to), { recursive: true });
    if ((await lstat(to).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    }))?.isSymbolicLink()) throw new Error('A bundle cannot overwrite a symbolic link');
    await copyFile(from, to);
  }

  const [pDesktop, pUserWeb, pUserApi, pAdminWeb, pAdminApi] = packages.map(name => join(out, name));
  return { out, pDesktop, pUserWeb, pUserApi, pAdminWeb, pAdminApi };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await buildSeparatedBundle(process.argv[2] || join(repoRoot, 'dist-separated'));
  console.log('Built separated bundles at', res.out);
}
