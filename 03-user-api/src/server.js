import {startIndexing} from './knowledge-vector.js';

import { loadEnvFile } from 'node:process';
import { readFileSync } from 'node:fs';
import { buildApp } from './app.js';
import { loadIntegrations } from './integration-config.js';
import { config } from './config.js';
import { postgres } from './db.js';
import { createProviders } from './providers.js';
import { installModels } from './models.js';
import { startWorker } from './worker.js';
import { createExaSearch } from './web-search.js';
import { createVideoArchive } from './video-archive.js';
import { startEnterpriseWorkers } from './enterprise-workers.js';
import { createVideoDelivery } from './video-delivery.js';
import { createCustomerAnswer } from './customer-answer.js';
import { assertControlDatabase } from './workspace-database.js';
import { createFeishuBindings } from './feishu.js';
import { createWechatBindings } from './wechat-channel.js';
import { createWebdavBindings } from './webdav.js';
import { createRealtimeBindings } from './realtime-provider.js';
import { createSmsBindings } from './tencent-sms.js';

try {
  loadEnvFile();
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const settings = config();
let packagedStudio=false;
try {
  const revision=readFileSync(new URL('../release-revision.txt',import.meta.url),'utf8').trim();
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid packaged release revision');
  process.env.FAI_RELEASE_REVISION=revision;
  packagedStudio=true;
} catch (error) {if (error.code!=='ENOENT') throw error;}
const feishu=createFeishuBindings();
const cloudAssets=createWebdavBindings();
const db = postgres(settings.databaseUrl);
await assertControlDatabase(db);
const dedicatedDatabases = new Map([...settings.dedicatedDatabases].map(([key,url])=>[key,postgres(url)]));
const providers = installModels(createProviders(settings.gateway), settings.models);
const dependencies = { db, providers, videoDelivery:createVideoDelivery(), shops: settings.shops, feishu, cloudAssets, wechat:createWechatBindings(), sms:createSmsBindings(), realtimeVoice:createRealtimeBindings(),
  videoArchive: createVideoArchive(settings.videoArchiveOrigins) };
const app = await buildApp({ ...dependencies, integrations: loadIntegrations(), dedicatedDatabases, cloudAssets, packagedStudio,
  serviceRole: settings.serviceRole, serveStudio: settings.serveStudio,
  customerAnswer:createCustomerAnswer(providers,process.env.CUSTOMER_ASSISTANT_LOCAL_MODEL_ID), origins: settings.origins, trustProxy: settings.trustProxy, publicOpenApi: settings.publicOpenApi,
  webSearch:createExaSearch(process.env.EXA_API_KEY), logger: true });
await app.listen({ port: settings.port, host: settings.host });
const workerGroups = settings.serviceRole === 'admin-api' ? [] : [dependencies, ...[...dedicatedDatabases.keys()].map(key => ({
  ...dependencies, identityDb: db, resolveDatabase: () => app.workspaceDatabaseRouter.workerDatabase(key),
}))];
const workers = workerGroups.flatMap(group => [
  startWorker({...group, maintenanceOnly: true}, app.log),
  ...Array.from({length: settings.workerConcurrency}, (_, slot) => startWorker({
    ...group, tasksOnly: true, shortTasksOnly: settings.workerConcurrency > 1 && slot === 0,
  }, app.log)),
]);
const stopEnterprise = startEnterpriseWorkers(workerGroups,app.log);
const stopKnowledge=startIndexing(workerGroups,app.log);
async function shutdown() {
  process.removeListener('SIGINT', shutdown);
  process.removeListener('SIGTERM', shutdown);
  await Promise.all([app.close(),stopEnterprise(),stopKnowledge(), ...workers.map(stop=>stop())]);
  await Promise.all([db.close(), ...[...dedicatedDatabases.values()].map(pool=>pool.close())]);
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
