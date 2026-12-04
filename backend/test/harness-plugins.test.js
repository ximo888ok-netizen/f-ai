import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname,join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { promisify } from 'node:util';
import Fastify from 'fastify';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { installedHarnessBundle } from '../src/harness-runtime.js';
import { stageHarnessProfile } from '../src/harness-profile-transaction.js';


test('desktop capability refuses requests outside a local personal owner context', async t => {
  const { registerHarnessPlugins } = await import('../src/harness-plugins.js');
  const app = Fastify();
  t.after(() => app.close());
  app.decorate('authenticateWorkspace', async request => {
    request.context = { workspaceId: request.headers['x-workspace-id'], role: 'owner', kind: 'personal' };
  });
  registerHarnessPlugins(app);
  const headers = { 'x-workspace-id': randomUUID() };
  const response = await app.inject({ url: '/v1/harness/plugins', headers });
  assert.deepEqual(response.json(), { available: false, items: [] });
  assert.equal((await app.inject({ method: 'POST', url: '/v1/harness/plugins', headers, payload: { source: '--help' } })).statusCode, 503);
});

test('a repeated GitHub install recognizes the saved repository, including pnpm SSH normalization',()=>{
  const target={spec:'git+https://github.com/Team/Extensions.git#stable'};
  for(const spec of [target.spec,'github:team/extensions#stable','git+ssh://git@github.com/Team/Extensions.git#stable']){
    const state={manifest:{dependencies:{existing:'1.0.0',bundle:spec}},entries:[{name:'existing',bundle:true},{name:'bundle',bundle:true}]};
    assert.equal(installedHarnessBundle(target,state,state)?.name,'bundle');
    const two={manifest:{dependencies:{...state.manifest.dependencies,preview:'github:team/extensions#next'}},
      entries:[...state.entries,{name:'preview',bundle:true}]};
    assert.equal(installedHarnessBundle(target,two,two)?.name,'bundle');
    assert.equal(installedHarnessBundle({spec:'git+https://github.com/other/extensions'},state,state),undefined);
    const plain={...state,entries:[{name:'existing',bundle:true},{name:'bundle',bundle:false}]};
    assert.equal(installedHarnessBundle(target,state,plain),undefined);
  }
});

test('a timed-out operation with partial manifest, lock and module writes leaves the published tree intact',async t=>{
  const profiles=await mkdtemp(join(tmpdir(),'fai-harness-staging-')),live=join(profiles,'web');
  t.after(()=>rm(profiles,{recursive:true,force:true}));
  await mkdir(join(live,'node_modules','old'),{recursive:true});
  await writeFile(join(live,'package.json'),'original manifest');
  await writeFile(join(live,'pnpm-lock.yaml'),'original lock');
  await writeFile(join(live,'node_modules','old','index.js'),'original module');
  await assert.rejects(stageHarnessProfile(live,async stage=>{
    await writeFile(join(stage,'package.json'),'partial manifest');
    await writeFile(join(stage,'pnpm-lock.yaml'),'partial lock');
    await mkdir(join(stage,'node_modules','old'),{recursive:true});
    await writeFile(join(stage,'node_modules','old','index.js'),'partial module');
    throw new DOMException('stopped','TimeoutError');
  }),{name:'TimeoutError'});
  for(const [file,expected] of [['package.json','original manifest'],['pnpm-lock.yaml','original lock'],['node_modules/old/index.js','original module']]){
    assert.equal(await readFile(join(live,file),'utf8'),expected);
  }
});

// One real registry version deliberately lacks a bundle. The HTTP gate holds the official
// pnpm operation in flight while readers and a competing writer observe the active workspace.
async function plainRegistry(t,temp,name){
  const root=join(temp,'registry'),pkg=join(root,'package');
  await mkdir(pkg,{recursive:true});
  const metadata={name,version:'2.0.0'};
  await writeFile(join(pkg,'package.json'),JSON.stringify(metadata));
  const archive=join(root,'plain.tgz');
  await promisify(execFile)('tar',['-czf',archive,'-C',root,'package'],{windowsHide:true});
  const bytes=await readFile(archive),integrity='sha512-'+createHash('sha512').update(bytes).digest('base64');
  let release,seen,address;
  const requestStarted=new Promise(resolve=>{seen=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const server=createServer(async(req,res)=>{
    if(req.url==='/package.tgz'){res.end(bytes);return;}
    if(req.url!=='/'+name){res.writeHead(404);res.end();return;}
    seen();await gate;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({name,'dist-tags':{latest:metadata.version},versions:{[metadata.version]:{...metadata,dist:{tarball:address+'package.tgz',integrity}}}}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  address='http://127.0.0.1:'+server.address().port+'/';
  t.after(()=>{release();server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  return {address,requestStarted,release};
}

test('the official Harness CLI manages a real local bundle in an isolated workspace profile', {
  skip: !process.env.FAI_TEST_HARNESS_CLI, timeout: 180000,
}, async t => {
  const { createHarnessPlugins } = await import('../src/harness-plugins.js');
  const temp = await mkdtemp(join(tmpdir(), 'fai-harness-test-'));
  t.after(()=>rm(temp,{recursive:true,force:true,maxRetries:3}));
  const fixture = join(temp, 'fixture');
  await mkdir(fixture);
  await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'fai-harness-test-bundle', version: '1.0.0',
    type: 'module', dsh: { bundle: { patch: './cordis.patch.yml' } } }));
  await writeFile(join(fixture, 'cordis.patch.yml'), '- insert:\n    - id: fai-test-bundle\n      name: ./index.js\n');
  await writeFile(join(fixture, 'index.js'), 'export const name = "fai-test-bundle"; export function apply() {}\n');
  const workspace = randomUUID();
  const cli = resolve(process.env.FAI_TEST_HARNESS_CLI);
  const harness = createHarnessPlugins({ cli, directory: temp });
  const dump = async () => (await promisify(execFile)(process.execPath, [cli, '--profile', 'web', '--dump-config'], {
    env: { ...process.env, DSH_HOME: join(temp, workspace) }, timeout: 30000, windowsHide: true,
  })).stdout;
  assert.deepEqual(await harness.list(workspace), []);
  await harness.install(workspace, fixture);
  assert.deepEqual((await harness.list(workspace)).map(({ name, version, enabled }) => ({ name, version, enabled })),
    [{ name: 'fai-harness-test-bundle', version: '1.0.0', enabled: true }]);
  assert.match(await dump(), /fai-test-bundle/);
  assert.deepEqual(await harness.list(randomUUID()), []);
  await harness.setEnabled(workspace, 'fai-harness-test-bundle', false);
  assert.equal((await harness.list(workspace))[0].enabled, false);
  assert.doesNotMatch(await dump(), /fai-test-bundle/);
  const live=join(temp,workspace,'profiles','web'),name='fai-harness-test-bundle';
  const registry=await plainRegistry(t,temp,name);
  await writeFile(join(live,'.npmrc'),'registry='+registry.address+'\nfetch-retries=0\n');
  const snapshot=async()=>Promise.all(['package.json','pnpm-lock.yaml','node_modules/'+name+'/package.json'].map(f=>readFile(join(live,f),'utf8')));
  const original=await snapshot(),physical=await realpath(live),pluginPath=await realpath(join(live,'node_modules',name));
  const failure=assert.rejects(harness.install(workspace,name+'@2.0.0'),error=>error.code==='HARNESS_NO_BUNDLE');
  try {
    await Promise.race([registry.requestStarted,failure.then(()=>{throw new Error('installation ended before its registry request');})]);
    assert.equal((await harness.list(workspace))[0].version,'1.0.0');
    const other=createHarnessPlugins({cli,directory:temp});
    await assert.rejects(other.setEnabled(workspace,name,true),error=>error.code==='HARNESS_BUSY');
    assert.deepEqual(await other.list(randomUUID()),[]);
  }finally{registry.release();}
  await failure;
  assert.deepEqual(await snapshot(),original);
  assert.equal(await realpath(live),physical);assert.equal(await realpath(join(live,'node_modules',name)),pluginPath);
  assert.equal((await harness.list(workspace))[0].enabled,false);
  const broken=join(temp,'broken');
  await mkdir(broken);
  await writeFile(join(broken,'package.json'),JSON.stringify({name,version:'3.0.0',dsh:{bundle:{patch:'./missing.yml'}}}));
  await assert.rejects(harness.install(workspace,broken),error=>['HARNESS_NO_BUNDLE','HARNESS_OPERATION_FAILED'].includes(error.code));
  assert.deepEqual(await snapshot(),original);

  const stub=join(temp,'interrupted-pnpm.cjs');
  await writeFile(stub,"const fs=require('node:fs');fs.writeFileSync('pnpm-lock.yaml','partial lock');console.log('partial-ready');setInterval(()=>{},1000);");
  const {runPluginCommand}=await import(pathToFileURL(createRequire(cli).resolve('@deepseek-ai/dsh-plugin-manager/operations')).href);
  const cancel=new AbortController();
  let partial=false;
  await assert.rejects(stageHarnessProfile(live,async stage=>{
    const result=await runPluginCommand({profile:'web',dir:stage,cwd:temp,installAnchor:resolve(dirname(cli),'../package.json')},['install'],{
      command:process.execPath,args:[stub],execution:'service',outputBytes:1024,
      signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(10000)]),
      onOutput(text){if(text.includes('partial-ready')){partial=true;cancel.abort();}},
    });
    assert.notEqual(result.exitCode,0);
    throw new DOMException('cancelled','AbortError');
  }));
  assert.equal(partial,true);
  assert.deepEqual(await snapshot(),original);
  // A process can exit between the two renames that publish the prepared junction.
  await rename(live,join(temp,workspace,'profiles','.fai-web-previous'));
  assert.equal((await harness.list(workspace))[0].version,'1.0.0');
  await harness.setEnabled(workspace,name,true);
  assert.match(await dump(),/fai-test-bundle/);
  const nextBundle=join(temp,'next-bundle');
  await mkdir(nextBundle);
  await writeFile(join(nextBundle,'package.json'),JSON.stringify({name,version:'1.1.0',type:'module',dsh:{bundle:{patch:'./cordis.patch.yml'}}}));
  await writeFile(join(nextBundle,'cordis.patch.yml'),'- insert:\n    - id: fai-upgraded-bundle\n      name: ./index.js\n');
  await writeFile(join(nextBundle,'index.js'),'export function apply() {}\n');
  await harness.setEnabled(workspace,name,false);
  await harness.install(workspace,nextBundle);
  assert.equal((await harness.list(workspace))[0].version,'1.1.0');
  assert.equal((await harness.list(workspace))[0].enabled,false);
  assert.equal(await realpath(join(live,'node_modules',name)),await realpath(nextBundle));
  await harness.setEnabled(workspace,name,true);
  assert.match(await dump(),/fai-upgraded-bundle/);
  await harness.remove(workspace, 'fai-harness-test-bundle');
  assert.deepEqual(await harness.list(workspace), []);

});
