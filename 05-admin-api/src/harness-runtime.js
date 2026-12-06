import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { readableHarnessProfile, stageHarnessProfile, withHarnessProfile } from './harness-profile-transaction.js';
import { ApiError, invalid, notFound } from './http.js';

const namePattern = '(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*';
const packageName = new RegExp('^' + namePattern + '$');
const npmSource = new RegExp('^(' + namePattern + ')(?:@[a-zA-Z0-9][a-zA-Z0-9.+_-]*)?$');
const gitSource = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:#[\w./-]+)?$/i;
const safeId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const profile = 'web';

async function json(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

async function installTarget(source) {
  const value = source.trim();
  const npm = npmSource.exec(value);
  if (npm) return { spec: value, name: npm[1] };
  if (gitSource.test(value)) return { spec: 'git+' + value };
  if (isAbsolute(value) && !value.startsWith('\\\\') && !/[^\S ]/.test(value)) {
    const local = await json(join(value, 'package.json'));
    if (packageName.test(local?.name ?? '') && local.dsh?.bundle?.patch) {
      return { spec: 'link:' + resolve(value), name: local.name };
    }
    throw invalid('请选择包含 dsh.bundle 声明的本地插件目录。');
  }
  throw invalid('请输入 npm 包名、GitHub 仓库 HTTPS 地址或本地插件的绝对目录。');
}

function registryArgument(registry) {
  if (!registry) return [];
  let url;
  try { url = new URL(registry); } catch { throw invalid('安装源地址无效。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw invalid('安装源需要使用不含凭据的 HTTPS 地址。');
  }
  return ['--registry=' + url.href];
}

async function readProfile(directory) {
  const file = join(directory, 'package.json');
  const manifest = await json(file);
  const bundles = manifest?.dsh?.profile?.bundles ?? [];
  const dependencies = Object.keys(manifest?.dependencies ?? {}).filter(name => packageName.test(name));
  const entries = await Promise.all(dependencies.map(async name => {
    const metadata = await json(join(directory, 'node_modules', name, 'package.json'));
    return { name, version: metadata?.version ?? null, description: metadata?.description ?? '',
      bundle: Boolean(metadata?.dsh?.bundle?.patch), enabled: bundles.includes(name), missing: !metadata };
  }));
  return { file, manifest, bundles, entries };
}

async function saveProfile(file, manifest) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    await rename(temporary, file);
  } finally { await rm(temporary, { force: true }); }
}

function githubSource(spec) {
  if (typeof spec !== 'string') return null;
  const match = /^(?:(?:git\+)?https?:\/\/github\.com\/|(?:git\+)?ssh:\/\/git@github\.com\/|git@github\.com:|github:)([\w.-]+)\/([\w.-]+?)(?:\.git)?(#.*)?$/i.exec(spec);
  return match ? { repository: (match[1] + '/' + match[2]).toLowerCase(), ref: match[3] ?? '' } : null;
}

export function installedHarnessBundle(target, previous, next) {
  if (target.name) return next.entries.find(entry => entry.name === target.name && entry.bundle);
  const source = githubSource(target.spec);
  if (!source) return;
  const deps = next.manifest?.dependencies ?? {};
  const matches = next.entries.filter(entry => githubSource(deps[entry.name])?.repository === source.repository);
  const exact = matches.filter(entry => githubSource(deps[entry.name]).ref === source.ref);
  const candidates = exact.length ? exact : matches;
  if (candidates.length) return candidates.length === 1 && candidates[0].bundle ? candidates[0] : undefined;
  const changed = next.entries.filter(entry => deps[entry.name] !== previous.manifest?.dependencies?.[entry.name]);
  if (changed.length === 1 && changed[0].bundle) return changed[0];
}

export function createHarnessPlugins({ cli, directory }) {
  if (!cli || !directory || !isAbsolute(cli) || !isAbsolute(directory)) return null;
  const homeFor = workspace => {
    if (!safeId.test(workspace)) throw invalid('工作区标识无效。');
    return join(directory, workspace);
  };
  const require=createRequire(cli);
  const load=specifier=>import(pathToFileURL(require.resolve(specifier)).href);
  async function runtime(){
    try {
      const [ops,locks,boot]=await Promise.all([load('@deepseek-ai/dsh-plugin-manager/operations'),
        load('@deepseek-ai/dsh-atomic-write'),load('@deepseek-ai/dsh-app-boot')]);
      if(typeof ops.runPluginCommand!=='function' || typeof locks.withFileLock!=='function')throw new Error();
      return {runPluginCommand:ops.runPluginCommand,withFileLock:locks.withFileLock,boot};
    }catch{throw new ApiError(503,'HARNESS_UNAVAILABLE','当前 Harness 安装缺少支持的插件管理或文件锁组件。');}
  }
  async function run(home,dir,args,manager,registry) {
    const installAnchor=resolve(dirname(cli),'../package.json'),bin=resolve(dirname(cli), '../../../.bin');
    const parameters=[...args,...registryArgument(registry)];
    try {
      const result=await manager.runPluginCommand({profile,dir,home,cwd:home,installAnchor},parameters,{
        execution:'service',env:{PATH:bin+delimiter+process.env.PATH,DSH_HOME:home},outputBytes:16384,
        signal:AbortSignal.timeout(120000),idleTimeoutMs:120000,lookupTimeoutMs:120000,
      });
      if(result.exitCode!==0 || result.timedOut)throw new Error();
    }catch{throw new ApiError(502,'HARNESS_OPERATION_FAILED','Harness 未完成操作。请检查运行时、安装源、插件兼容版本或本地配置。');}
  }
  async function change(workspace,operation){
    const home=homeFor(workspace),manager=await runtime();
    return withHarnessProfile(home,manager.withFileLock,async live=>operation(home,await readProfile(live),live,manager));
  }
  return {
    available: async () => (await stat(cli).catch(() => null))?.isFile() === true,
    list: async workspace => {
      const home=homeFor(workspace),dir=await readableHarnessProfile(home),snapshot=await readProfile(dir);
      const published=await readableHarnessProfile(home);
      return (dir===published?snapshot:await readProfile(published)).entries;
    },
    install: (workspace, source, registry) => change(workspace, async (home, previous, live, manager) => {
      const target = await installTarget(source);
      return stageHarnessProfile(live, async stage=>{
        await run(home,stage,['add','--save-exact',target.spec],manager,registry);
        const next=await readProfile(stage);
        const installed=installedHarnessBundle(target,previous,next);
        if(!installed)throw new ApiError(422,'HARNESS_NO_BUNDLE','该来源未安装可用的 Harness 插件包。');
        const pkg=join(stage,'node_modules',installed.name);
        const {dsh}=await json(join(pkg,'package.json'));
        try {
          manager.boot.assertBundlePlatform(dsh.bundle.platforms,process.platform);
          for(const file of manager.boot.bundlePatchPaths(pkg,dsh.bundle))manager.boot.loadOverlayPatches('dsh',file);
        }catch{throw new ApiError(422,'HARNESS_NO_BUNDLE','插件声明与当前平台不兼容，或 bundle 补丁无法加载。');}
        return next.entries;
      });
    }),
    setEnabled: (workspace, name, enabled) => change(workspace, async (_home, current,live) => {
      const entry = current.entries.find(entry => entry.name === name);
      if (!entry) throw notFound('Harness plugin');
      if (enabled && !entry.bundle) throw invalid('这个依赖没有可加载的插件声明。');
      if (entry.enabled === enabled) return current.entries;
      current.manifest.dsh.profile.bundles = enabled ? [...current.bundles, name] : current.bundles.filter(item => item !== name);
      await saveProfile(current.file, current.manifest);
      return (await readProfile(live)).entries;
    }),
    remove: (workspace, name) => change(workspace, async (home,current,live,manager) => {
      if (!current.entries.some(entry => entry.name === name)) throw notFound('Harness plugin');
      return stageHarnessProfile(live,async stage=>{
        await run(home,stage,['remove',name],manager);
        const {entries}=await readProfile(stage);
        if(entries.some(entry=>entry.name===name))throw new ApiError(502,'HARNESS_OPERATION_FAILED','Harness 未移除此插件包。');
        return entries;
      });
    }),
  };
}
