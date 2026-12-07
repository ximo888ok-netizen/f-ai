import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { startTaskFileArchive } from './desktop-task-files.js';
import { isAbsolute, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { buildApp } from './app.js';
import { loadIntegrations } from './integration-config.js';
import { migrate } from './db.js';
import { createProviders } from './providers.js';
import { modelDefinitions } from './config.js';
import { installModels } from './models.js';
import { startWorker } from './worker.js';
import { createVideoDelivery } from './video-delivery.js';
import { createRealtimeBindings } from './realtime-provider.js';
import { createSmsBindings } from './tencent-sms.js';
import { createHarnessPlugins } from './harness-plugins.js';

const port = Number(process.env.FAI_LOCAL_STUDIO_PORT ?? 8080);
const measure = process.env.FAI_DESKTOP_MEASURE === '1';
const mark = phase => {
  if (measure) console.log('Studio timing ' + phase + '=' + Math.round(performance.now()));
};
mark('backend-imports');
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid FAI_LOCAL_STUDIO_PORT');

const stateDir = process.env.FAI_DESKTOP_STATE_DIR;
if (stateDir) {
  if (!isAbsolute(stateDir)) throw new Error('FAI_DESKTOP_STATE_DIR must be an absolute path');
  await mkdir(stateDir,{recursive:true});
}
const db = new PGlite(stateDir ? join(stateDir,'database') : undefined);
let app;
try {
  await migrate(db);
  mark('backend-database');
  const dependencies = { db, providers: installModels(createProviders(), modelDefinitions()), shops: new Map(),
    realtimeVoice: createRealtimeBindings(), sms: createSmsBindings() };
  const desktopTrial = Boolean(stateDir) && process.env.FAI_DESKTOP_TRIAL === '1';
  const localOrigin = new URL('http://127.0.0.1:' + port).origin;
  const localApis = [process.env.FAI_USER_API_URL, process.env.FAI_ADMIN_API_URL].every(url => !url || url === localOrigin);
  const showTrial = desktopTrial && localApis && process.env.FAI_AUTH_MODE !== 'bearer';
  const studioDynamicConfig = (stateDir || process.env.FAI_USER_API_URL || process.env.FAI_ADMIN_API_URL || process.env.FAI_AUTH_MODE)
    ? {
        apiBaseUrl: process.env.FAI_USER_API_URL || '',
        adminApiBaseUrl: process.env.FAI_ADMIN_API_URL || '',
        authMode: process.env.FAI_AUTH_MODE || 'cookie',
        ...(stateDir ? { desktopTrial: showTrial } : {}),
      }
    : null;
  app = await buildApp({ ...dependencies, integrations: loadIntegrations(), videoDelivery: createVideoDelivery(),
    loopbackOnly: true, stateDir, desktopTrial: showTrial, studioDynamicConfig,
    serveStudio: process.env.FAI_SERVE_STUDIO ?? 'all',
    harnessPlugins: stateDir ? createHarnessPlugins({cli:process.env.FAI_HARNESS_CLI,directory:join(stateDir,'harness')}) : null });
  mark('backend-routes');
  const location = await app.listen({ host: '127.0.0.1', port });
  if (stateDir && process.env.FAI_WORKER_PAUSED !== undefined) {
    let paused = process.env.FAI_WORKER_PAUSED === '1';
    const commands = createInterface({ input: process.stdin });
    commands.on('line', line => {
      if (line === 'worker-pause') paused = true;
      if (line === 'worker-resume') paused = false;
    });
    dependencies.workerPaused = () => paused;
    dependencies.workerActivity = busy => console.log('Studio worker ' + (busy ? 'busy' : 'idle'));
  }
  const stopWorker = startWorker(dependencies, app.log);
  const stopArchive = stateDir && !process.env.FAI_USER_API_URL ?
    startTaskFileArchive(db,stateDir,dependencies.workerPaused,app.log) : null;
  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    process.stdin.pause();
    await Promise.all([app.close(), stopWorker(), stopArchive?.()]);
    await db.close();
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  if (stateDir) {
    process.stdin.once('end', shutdown);
    process.stdin.resume();
  }
  const entry = new URL(location);
  if (showTrial) entry.searchParams.set('desktopTrial', '1');
  console.log('Studio ' + (stateDir ? 'desktop' : 'demo') + ' ready at ' + entry.href);
} catch (err) {
  await app?.close();
  await db.close();
  throw err;
}
