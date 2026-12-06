import { chmod, copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adminWebPublicFiles, userWebPublicFiles } from '../src/studio.js';
import {
  adminApiDockerfile, adminApiEnvExample, adminApiReadme,
  adminWebDockerfile, adminWebNginxConf, adminWebReadme,
  apiStartScript, composeAuthDefaults, composeModelDefaults, desktopReadme, desktopStartPs1,
  rootDeployGuide, separatedComposeYaml,
  userApiDockerfile, userApiEnvExample, userApiReadme,
  userWebDockerfile, userWebNginxConf, userWebReadme,
} from './separated-templates.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const webSrcDir = join(repoRoot, '前端设计审查');
const backendSrcDir = join(repoRoot, 'backend');

async function copyFileSafe(src, dest) {
  await mkdir(dirname(dest), { recursive: true });
  await copyFile(src, dest);
}

async function copyPublicSubset(files, destStudioDir, skipNames = []) {
  for (const rel of files) {
    if (skipNames.includes(rel)) continue;
    await copyFileSafe(join(webSrcDir, rel), join(destStudioDir, rel));
  }
}

async function copyApiService(destDir, { includeMedia = true, docs = ['DEPLOYMENT.md'] } = {}) {
  await mkdir(destDir, { recursive: true });
  for (const f of ['package.json', 'package-lock.json', ...docs]) {
    await copyFileSafe(join(backendSrcDir, f), join(destDir, f));
  }
  const folders = includeMedia ? ['src', 'sdk', 'migrations', 'integrations', 'media-runtime'] : ['src', 'sdk', 'migrations'];
  for (const dir of folders) {
    await cp(join(backendSrcDir, dir), join(destDir, dir), { recursive: true });
  }
}

function runtimeConfigScript(admin = false) {
  return `globalThis.__FAI_CONFIG__ = Object.assign({\n` +
    `  apiBaseUrl: '',\n` +
    `  adminApiBaseUrl: '',\n` +
    `  workbenchUrl: ${admin ? "['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) ? location.protocol + '//' + location.hostname + '/' : ''" : "''"},\n` +
    `  merchantUrl: '',\n` +
    `  platformUrl: '',\n` +
    `  authMode: location.protocol === 'http:' ? 'bearer' : 'cookie',\n` +
    `}, globalThis.__FAI_CONFIG__ || {});\n`;
}

export async function buildSeparatedBundle(targetDir) {
  const out = resolve(targetDir);
  const managedDirs = ['01-desktop-client', '02-user-web', '03-user-api', '04-admin-web', '05-admin-api'];
  await mkdir(out, { recursive: true });
  for (const name of managedDirs) {
    await rm(join(out, name), { recursive: true, force: true });
  }

  // 1. Desktop Client (standalone Windows WebView2 + local runtime + user-only web)
  const pDesktop = join(out, '01-desktop-client');
  await cp(join(repoRoot, 'desktop', 'windows'), join(pDesktop, 'desktop', 'windows'), { recursive: true });
  await copyFileSafe(join(repoRoot, 'desktop', 'windows', 'desktop-config.example.json'), join(pDesktop, 'desktop-config.example.json'));
  await copyApiService(join(pDesktop, 'backend'), { includeMedia: true, docs: [] });
  await copyPublicSubset(userWebPublicFiles, join(pDesktop, '前端设计审查'));
  await copyFileSafe(join(webSrcDir, 'native-glass-design.css'), join(pDesktop, '前端设计审查', 'native-glass-design.css'));
  await writeFile(join(pDesktop, 'start-desktop-local.ps1'), desktopStartPs1(), 'utf8');
  await writeFile(join(pDesktop, 'README.md'), desktopReadme(), 'utf8');

  // 2. User Web Static Frontend
  const pUserWeb = join(out, '02-user-web');
  await copyFileSafe(join(webSrcDir, 'ai.html'), join(pUserWeb, 'index.html'));
  await copyFileSafe(join(webSrcDir, 'native-glass-design.css'), join(pUserWeb, 'native-glass-design.css'));
  await copyPublicSubset(userWebPublicFiles, join(pUserWeb, 'studio'), ['ai.html']);
  await writeFile(join(pUserWeb, 'studio', 'studio-config.js'), runtimeConfigScript(), 'utf8');
  await writeFile(join(pUserWeb, 'nginx.conf'), userWebNginxConf(), 'utf8');
  await writeFile(join(pUserWeb, 'Dockerfile'), userWebDockerfile(), 'utf8');
  await writeFile(join(pUserWeb, 'README.md'), userWebReadme(), 'utf8');

  // 3. User Business API
  const pUserApi = join(out, '03-user-api');
  await copyApiService(pUserApi, { includeMedia: true, docs: ['DEPLOYMENT.md', 'MODEL_API.md', 'model-providers.example.json'] });
  await writeFile(join(pUserApi, '.env.example'), userApiEnvExample(), 'utf8');
  await writeFile(join(pUserApi, 'compose-model.env'), composeModelDefaults(), 'utf8');
  await writeFile(join(pUserApi, 'Dockerfile'), userApiDockerfile(), 'utf8');
  const userStart = join(pUserApi, 'start.sh');
  await writeFile(userStart, apiStartScript('user-api'), 'utf8');
  await chmod(userStart, 0o755);
  await writeFile(join(pUserApi, 'README.md'), userApiReadme(), 'utf8');

  // 4. Admin Static Frontend (Merchant + Platform)
  const pAdminWeb = join(out, '04-admin-web');
  await copyFileSafe(join(webSrcDir, '商家管理后台.html'), join(pAdminWeb, 'merchant.html'));
  await copyFileSafe(join(webSrcDir, 'platform.html'), join(pAdminWeb, 'platform.html'));
  await writeFile(join(pAdminWeb, 'index.html'), '<!doctype html><meta http-equiv="refresh" content="0;url=/merchant">\n', 'utf8');
  await copyPublicSubset(adminWebPublicFiles, join(pAdminWeb, 'studio'), ['商家管理后台.html', 'platform.html']);
  await writeFile(join(pAdminWeb, 'studio', 'studio-config.js'), runtimeConfigScript(true), 'utf8');
  await writeFile(join(pAdminWeb, 'nginx.conf'), adminWebNginxConf(), 'utf8');
  await writeFile(join(pAdminWeb, 'Dockerfile'), adminWebDockerfile(), 'utf8');
  await writeFile(join(pAdminWeb, 'README.md'), adminWebReadme(), 'utf8');

  // 5. Admin Central Backend (Auth, Workspaces, Credits, Merchant, Platform)
  const pAdminApi = join(out, '05-admin-api');
  await copyApiService(pAdminApi, { includeMedia: false, docs: ['DEPLOYMENT.md', 'ADMIN_CONSOLE.md', 'AUTH.md'] });
  await writeFile(join(pAdminApi, '.env.example'), adminApiEnvExample(), 'utf8');
  await writeFile(join(pAdminApi, 'compose-auth.env'), composeAuthDefaults(), 'utf8');
  await writeFile(join(pAdminApi, 'Dockerfile'), adminApiDockerfile(), 'utf8');
  const adminStart = join(pAdminApi, 'start.sh');
  await writeFile(adminStart, apiStartScript('admin-api'), 'utf8');
  await chmod(adminStart, 0o755);
  await writeFile(join(pAdminApi, 'README.md'), adminApiReadme(), 'utf8');

  // Optional single-host Compose orchestration & root overview
  await writeFile(join(out, 'docker-compose.separated.yml'), separatedComposeYaml(), 'utf8');
  await writeFile(join(out, 'DEPLOY-SEPARATED.md'), rootDeployGuide(), 'utf8');

  return { out, pDesktop, pUserWeb, pUserApi, pAdminWeb, pAdminApi };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dest = process.argv[2] || join(repoRoot, 'dist-separated');
  const res = await buildSeparatedBundle(dest);
  console.log('Built separated bundles at', res.out);
}
