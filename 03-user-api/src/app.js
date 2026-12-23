import { registerIndustryPacks } from './industry-packs.js';
import { registerKnowledgeProfiles } from './knowledge-profiles.js';
import { registerKnowledgeAccess } from './knowledge-access.js';
import { registerKnowledgeIngest } from './knowledge-ingest.js';
import { registerKnowledgeResearch } from './knowledge-research.js';
import { registerKnowledgeSources } from './knowledge-sources.js';
import { registerGeneration } from './generation.js';
import metadata from '../package.json' with { type: 'json' };
import { catalog } from './catalog.js';
import { registerMerchantConnections } from './merchant-connections.js';
import { registerMerchantModels } from './merchant-models.js';
import { registerMerchantModelCredentials } from './merchant-model-credentials.js';
import { registerMerchantMembers } from './merchant-members.js';
import { registerMerchantActivity } from './merchant-activity.js';
import { registerMerchantSchedules } from './merchant-schedules.js';
import { registerMerchantDraftReview } from './merchant-draft-review.js';
import { registerMerchantAudit } from './merchant-audit.js';
import { featureReleases, registerMerchantFeatures, requireFeature } from './merchant-features.js';
import { registerProjects } from './merchant-projects.js';

import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import createValidatorBuilder from '@fastify/ajv-compiler';
import createSerializerBuilder from '@fastify/fast-json-stringify-compiler';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import compress from '@fastify/compress';
import swagger from '@fastify/swagger';
import { registerAgentConversations } from './agent-conversations.js';
import { registerAgentFileExtract } from './agent-file-extract.js';
import { registerAssets } from './assets.js';
import { desktopTrialAccountId, registerAuth } from './auth.js';
import { createAuthDelivery } from './auth-delivery.js';
import { registerAgency } from './agency.js';
import { contracts, errorContracts } from './contracts.js';
import { registerCustomerService } from './customer.js';
import { checkMigrations, migrationFiles, row } from './db.js';
import { ApiError, choice, object, route } from './http.js';
import { createProviders } from './providers.js';
import { registerSchedules } from './schedules.js';
import { registerListingDrafts } from './listing-drafts.js';
import { registerStudio } from './studio.js';
import { registerShopOperations } from './shop-operations.js';
import { registerStudioProducts } from './studio-products.js';
import { registerSupport } from './support.js';
import { registerModels } from './models.js';
import { registerRealtimeVoice } from './realtime-voice.js';
import { registerTasks } from './tasks.js';
import { registerWallet } from './wallet.js';
import { registerWorkspaceAdmin } from './workspace-admin.js';
import { registerWorkspace } from './workspace.js';
import { registerWorkspaceLibrary } from './workspace-library.js';
import { registerWorkspaceResources } from './workspace-resources.js';
import { registerSkillMarkets } from './skill-markets.js';
import { registerHarnessPlugins } from './harness-plugins.js';
import { registerWorkspaceDiagnostics } from './workspace-diagnostics.js';
import { registerVersionHelp } from './version-help.js';
import { registerWebSearch } from './web-search.js';
import { workspaceDatabaseRouter } from './workspace-database.js';
import { registerStudioPsd } from './studio-psd.js';
import { registerCloudAssets } from './cloud-assets.js';
import { registerFeishuChannel } from './feishu-channel.js';
import { registerWechatChannels } from './wechat-channel.js';
import { registerSmsChannel } from './sms-channel.js';
import { registerVideoDelivery } from './video-delivery.js';
import { registerRightsNotices } from './rights-notices.js';
import { registerSkillRuns } from './skill-runs.js';
import { registerImageStudio } from './image-studio.js';
import { registerProductImagePlans } from './product-image-plans.js';
import { registerImagePreflight } from './image-preflight.js';
import { registerStoryboards } from './video-storyboards.js';
import { registerProductStoryboards } from './product-storyboards.js';
import { registerCopywritingReview } from './copywriting-review.js';
import { installIntegrations, registerIntegrations } from './plugin-integrations.js';
import { installMediaSkills, registerMediaSkills } from './media-skill-runtime.js';
import { registerDeskShops } from './desk-shops.js';
import { taobaoSettings, registerShopAuth } from './shop-authorization.js';
import { createCsLoginManager } from './cs/cs-login-manager.js';
import { createPddScanLoginManager } from './cs/pdd-scan-login.js';
import { registerCsShopRoutes } from './cs/cs-shop-routes.js';
import { registerCsOrderRoutes } from './cs/cs-order-routes.js';
import { createPddCsRuntime } from './cs/pdd-cs-runtime.js';
import { createDouyinCsRuntime } from './cs/douyin-cs-runtime.js';
import { createQianniuCsRuntime } from './cs/qianniu-cs-runtime.js';
import { createCsRuntimeCoordinator } from './cs/cs-runtime-coordinator.js';
import { registerCsRuntimeRoutes } from './cs/cs-runtime-routes.js';
import { registerCsManageRoutes } from './cs/cs-manage-routes.js';
import { registerEnterpriseVideo } from './enterprise-video.js';
import { registerOpsApprovals } from './ops/ops-approvals.js';
import { registerOpsRoutes } from './ops/ops-routes.js';
import { registerOpsParityRoutes } from './ops/ops-parity-routes.js';

import { registerCopywritingDrafts } from './copywriting-drafts.js';
import { platformOperator, platformOperators, registerPlatformControls } from './platform-controls.js';
import { registerPlatformDirectory } from './platform-directory.js';
import { registerPlatformActivity } from './platform-activity.js';
import { registerPlatformCommerce } from './platform-commerce.js';
import { createModelVault, createWebSearchRegistry, loadRuntimeModelConfigs, registerRuntimeModels } from './runtime-models.js';
import { registerCloudBeta } from './cloud-beta.js';

function reuseCompiledSchemas(compile, keyOf) {
  const compiled = new Map();
  return input => {
    const key = JSON.stringify(keyOf(input));
    if (!compiled.has(key)) compiled.set(key, compile(input));
    return compiled.get(key);
  };
}

const desktopCompilers = {
  buildValidator: (schemas, options) => reuseCompiledSchemas(
    createValidatorBuilder()(schemas, options), input => [input.httpPart, input.schema]),
  buildSerializer: (schemas, options) => reuseCompiledSchemas(
    createSerializerBuilder()(schemas, options), input => input.schema),
};

export async function buildApp({
  integrations = {}, integrationRunner, mediaRuntime, shopAuth = taobaoSettings(), shopTokenExchange,
  db, authVerification = createAuthDelivery(), providers = createProviders(), shops = new Map(), origins = [], logger = false, webSearch = null,
  dedicatedDatabases = new Map(), packagedStudio = false, trustProxy = [], publicOpenApi = true,
  cloudAssets = new Map(), feishu = new Map(), wechat = new Map(), sms = new Map(), realtimeVoice = new Map(),
  videoDelivery = null, customerAnswer = null, loopbackOnly = false, harnessPlugins = null,
  platformOperatorIds = platformOperators(), stateDir = null, desktopTrial = false,
  csLoginOptions = {},
  csRuntimeOptions = {},
  opsOptions = {},
  requestRateLimitMax = process.env.FAI_BETA_NO_LIMIT === 'true' ? 3000 : 600,
  serviceRole = 'all',
  serveStudio = serviceRole === 'all' ? 'all' : 'none',
  studioDynamicConfig = null,
  releases = featureReleases(process.env.FAI_FEATURE_RELEASES_JSON),
}) {
  const isUserApi = serviceRole === 'all' || serviceRole === 'user-api';
  const isAdminApi = serviceRole === 'all' || serviceRole === 'admin-api';
  const app = Fastify({
    logger,
    trustProxy: !loopbackOnly && trustProxy.length ? trustProxy : false,
    genReqId: () => randomUUID(),
    logController: new Fastify.LogController({ disableRequestLogging: true }),
    bodyLimit: 15000000,
    ajv: { customOptions: { removeAdditional: false } },
    ...(loopbackOnly && stateDir ? { schemaController: { compilersFactory: desktopCompilers } } : {}),
  });
  await app.register(cors, {
    origin: origins,
    allowedHeaders: ['authorization', 'content-type', 'x-workspace-id', 'x-fai-studio-account', 'idempotency-key', 'x-ops-approval-id'],
    exposedHeaders: ['content-disposition', 'x-content-sha256', 'x-request-id', 'retry-after', 'x-ops-approval-id'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  });
  await app.register(rateLimit, {
    global: true,
    max: requestRateLimitMax,
    timeWindow: '1 minute',
    errorResponseBuilder: () => new ApiError(429, 'RATE_LIMITED', 'Too many requests'),
  });
  await app.register(compress, { global: false, encodings: ['br', 'gzip'] });
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'f-ai Platform API', version: metadata.version },
      components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
      },
    },
  });

  app.addHook('onRoute', options => {

    const response = contracts.get(options.url)?.[options.method] ?? options.schema?.response;
    if (response && options.schema) {
      options.schema.response = Object.fromEntries(Object.entries({...response,...errorContracts}).map(([status,schema]) => [
        status, {...schema,headers:{...schema.headers,'x-request-id':{type:'string',description:'Server request identifier'}}},
      ]));
    }
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff').header('x-request-id', request.id);
    if (loopbackOnly && request.headers.host !== '127.0.0.1:'+request.raw.socket.localPort) {
      throw new ApiError(403,'LOCAL_HOST_REQUIRED','Access the desktop workspace through its local address');
    }
  });

  app.setErrorHandler((error, request, reply) => {
    let failure;
    if (error instanceof ApiError) failure = error;
    else if (error.validation) failure = new ApiError(400, 'INVALID_INPUT', error.message);
    else if (error.statusCode === 413) failure = new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    else if (error.statusCode === 415) failure = new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Use application/json');
    else if (error.statusCode === 400) failure = new ApiError(400, 'INVALID_INPUT', 'Invalid request');
    else {
      request.log.error({ errorCode: error.code }, 'Request processing failed');
      failure = new ApiError(500, 'INTERNAL_ERROR', 'The server could not complete this request');
    }
    if (failure.statusCode === 401) reply.header('www-authenticate', 'Bearer');
    return reply.code(failure.statusCode).send({ error: { code: failure.code, message: failure.message, requestId: request.id,
      ...(failure.errors ? {errors:failure.errors} : {}) } });
  });

  app.setNotFoundHandler((request, reply) => reply.code(404).send({
    error: { code: 'NOT_FOUND', message: 'Route not found', requestId: request.id },
  }));

  app.addHook('onResponse',async (request,reply)=>{
    request.log.info({method:request.method,route:request.routeOptions.url ?? 'unmatched',
      status:reply.statusCode,durationMs:Math.round(reply.elapsedTime)},'HTTP request');
  });

  const requiredMigrations = await migrationFiles();
  const databaseRouter = workspaceDatabaseRouter(db, dedicatedDatabases, requiredMigrations);
  const workspaceDb = databaseRouter.db;
  const runtimes = isUserApi ? await installIntegrations(providers, integrations, integrationRunner) : null;
  const mediaDirectory = isUserApi ? await installMediaSkills(providers, mediaRuntime, loopbackOnly) : null;
  app.decorate('workspaceDatabaseRouter', databaseRouter);
  app.decorate('withWorkspaceDatabase', (id, handler) => databaseRouter.run(id, handler));
  app.get('/health', { schema: { tags: ['Health'], summary: 'Check server liveness' } }, async () => ({ status: 'ok' }));
  app.get('/version',{schema:{tags:['Health'],summary:'Read the configured release revision'}},async()=>({
    revision:/^[a-f0-9]{40}$/.test(process.env.FAI_RELEASE_REVISION || '')?process.env.FAI_RELEASE_REVISION:null,
  }));
  app.get('/ready', { schema: { tags: ['Health'], summary: 'Check the database and migration readiness' } }, async () => {
    try {
      if (!(await checkMigrations(db, requiredMigrations))) throw new Error('Migration missing');
    } catch {
      throw new ApiError(503, 'DATABASE_UNAVAILABLE', 'Database or required migration is unavailable');
    }
    return { status: 'ready' };
  });
  if (publicOpenApi) app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  registerStudio(app, packagedStudio, loopbackOnly && Boolean(stateDir), { uiScope: serveStudio, dynamicConfig: studioDynamicConfig });
  registerVersionHelp(app);
  const trialEnabled = desktopTrial && loopbackOnly && Boolean(stateDir);
  registerAuth(app, db, authVerification, trialEnabled, platformOperatorIds);
  registerWorkspace(app, workspaceDb);
  registerKnowledgeAccess(app, workspaceDb, db);
  registerIndustryPacks(app, workspaceDb);
  registerWallet(app, workspaceDb, trialEnabled ? desktopTrialAccountId : null);
  await registerCloudBeta(app, { db, workspaceDb, providers, platformOperatorIds, stateDir });
  app.decorate('verifyFeature', async (context, plugin) => {
    const capability = catalog.get(plugin);
    const feature = capability?.pluginId ?? plugin;
    if (['operations','customer-service','video'].includes(feature) && await row(db,
      'SELECT 1 FROM account_plugin_entitlements WHERE account_id=$1 AND plugin_id=$2 AND NOT unlocked',
      [context.accountId,feature])) throw new ApiError(403,'FEATURE_REVOKED','该账号的功能授权已撤销。');
    return requireFeature(workspaceDb, context, capability?.pluginId ?? plugin, capability?.id);
  });

  if (isAdminApi) {
    const platform = { control: db, router: databaseRouter, requireOperator: platformOperator(platformOperatorIds), providers, realtimeVoice };
    registerPlatformControls(app, platform);
    registerPlatformDirectory(app, platform);
    registerPlatformActivity(app, platform);
    registerPlatformCommerce(app, platform);
    registerMerchantMembers(app, db);
    registerMerchantActivity(app, workspaceDb);
    registerMerchantSchedules(app, workspaceDb);
    registerMerchantDraftReview(app, workspaceDb);
    registerMerchantAudit(app, db, workspaceDb);
    registerMerchantFeatures(app, workspaceDb, providers, releases, databaseRouter.withMemberEligibility);
    registerProjects(app, workspaceDb, databaseRouter.withMemberEligibility);
    registerMerchantConnections(app, workspaceDb, { providers, shops, cloudAssets, feishu, integrations });
    registerMerchantModels(app, workspaceDb, providers);
    registerMerchantModelCredentials(app, workspaceDb, providers);
    route(app, 'GET', '/v1/merchant/context', {
      manager: true, enterprise: true, database: 'identity', tags: ['Merchant'], summary: 'Read access to the merchant workspace',
    }, request => ({ role: request.context.role, workspaceId: request.context.workspaceId }));
    route(app, 'GET', '/v1/workspace/database', {
      database: 'identity', manager: true, tags: ['Workspace support'], summary: 'Read the current workspace database mode and connection state',
      response: { 200: object({ mode: choice('shared', 'dedicated'), state: choice('ready', 'preparing', 'unavailable') }) },
    }, request => databaseRouter.status(request.context.workspaceId));
    registerWorkspaceAdmin(app, workspaceDb);
    registerAgency(app, workspaceDb);
    registerWorkspaceDiagnostics(app, workspaceDb, requiredMigrations);
  }

  const webSearchRegistry = createWebSearchRegistry(webSearch);
  const modelVault = stateDir ? await createModelVault({ stateDir }) : null;
  if (modelVault) await loadRuntimeModelConfigs(db, providers, modelVault, webSearchRegistry);

  if (isUserApi) {
    registerHarnessPlugins(app, loopbackOnly && stateDir ? harnessPlugins : null);
    registerKnowledgeProfiles(app, workspaceDb);
    registerKnowledgeIngest(app, workspaceDb);
    registerKnowledgeResearch(app, workspaceDb, providers, db);
    registerKnowledgeSources(app, workspaceDb, {feishu,cloudAssets});
    registerGeneration(app, workspaceDb);
    registerStudioProducts(app, workspaceDb);
    registerStudioPsd(app, workspaceDb, videoDelivery);
    registerVideoDelivery(app, workspaceDb, videoDelivery);
    registerStoryboards(app, workspaceDb, videoDelivery);
    registerEnterpriseVideo(app, workspaceDb, videoDelivery, db);
    registerOpsApprovals(app, workspaceDb);
    registerProductStoryboards(app, workspaceDb, providers, shops, videoDelivery);
    registerListingDrafts(app, workspaceDb);
    registerShopOperations(app, workspaceDb);
    registerWorkspaceLibrary(app, workspaceDb);
    registerWorkspaceResources(app, workspaceDb);
    registerSkillMarkets(app, workspaceDb);
    registerSkillRuns(app, workspaceDb, providers, shops);
    registerRightsNotices(app, workspaceDb);

    const csVault = csLoginOptions.vault ?? modelVault ?? await createModelVault({
      stateDir,
      secretHex: process.env.FAI_SHOP_GRANT_KEY || process.env.FAI_MODEL_SECRET_KEY,
    });
    const pddCsRuntime = createPddCsRuntime({ db: workspaceDb, vault: csVault, providers, ...csRuntimeOptions, ...(csRuntimeOptions.pdd ?? {}) });
    const douyinCsRuntime = createDouyinCsRuntime({ db: workspaceDb, vault: csVault, providers, stateDir, ...csRuntimeOptions, ...(csRuntimeOptions.douyin ?? {}) });
    const qianniuCsRuntime = createQianniuCsRuntime({ db: workspaceDb, vault: csVault, providers, ...csRuntimeOptions, ...(csRuntimeOptions.qianniu ?? {}) });
    const csRuntime = createCsRuntimeCoordinator({ db: workspaceDb, providers, pdd: pddCsRuntime, douyin: douyinCsRuntime, qianniu: qianniuCsRuntime });
    const csLoginManager = createCsLoginManager({ db: workspaceDb, vault: csVault, stateDir, ...csLoginOptions, replacePddCredentials: csRuntime.replacePddCredentials });
    const pddScanManager = createPddScanLoginManager({
      db: workspaceDb, vault: csVault, replacePddCredentials: csRuntime.replacePddCredentials, verifiers: csLoginOptions.verifiers, fetchImpl: csLoginOptions.pddScanFetchImpl,
    });
    app.addHook('onClose', async () => {
      await csRuntime.closeAll();
      await csLoginManager.closeAll();
    });
    registerWebSearch(app, webSearchRegistry);
    registerAssets(app, workspaceDb);
    registerImageStudio(app, workspaceDb);
    const retryProductImageTask = registerProductImagePlans(app, workspaceDb, providers, shops);
    registerImagePreflight(app, workspaceDb);
    registerCopywritingReview(app, workspaceDb);
    registerCopywritingDrafts(app, workspaceDb);
    registerCloudAssets(app, workspaceDb, cloudAssets);
    registerFeishuChannel(app, workspaceDb, feishu);
    registerWechatChannels(app, workspaceDb, wechat);
    registerSmsChannel(app, workspaceDb, sms);
    registerSupport(app, workspaceDb, Boolean(modelVault));
    registerAgentConversations(app, workspaceDb);
    registerAgentFileExtract(app);
    registerCustomerService(app, workspaceDb, customerAnswer, integrations);
    registerCsShopRoutes(app, workspaceDb, { vault: csVault, loginManager: csLoginManager, scanManager: pddScanManager, verifiers: csLoginOptions.verifiers, csRuntime });
    registerCsOrderRoutes(app, workspaceDb, { vault: csVault, ...(csRuntimeOptions.orders ?? {}) });
    registerCsRuntimeRoutes(app, workspaceDb, { csRuntime });
    registerCsManageRoutes(app, workspaceDb, { vault: csVault, providers });
    registerOpsRoutes(app, workspaceDb, { vault: csVault, providers, ...opsOptions });
    registerOpsParityRoutes(app, workspaceDb, { vault: csVault, providers, ...opsOptions });
    registerDeskShops(app, workspaceDb, integrations, shopAuth);
    registerShopAuth(app, workspaceDb, shopAuth, shopTokenExchange);
    registerIntegrations(app, workspaceDb, integrations, runtimes, integrationRunner, shopAuth);
    registerMediaSkills(app, workspaceDb, providers, mediaDirectory);
    registerModels(app, providers, workspaceDb);
    registerRealtimeVoice(app, workspaceDb, realtimeVoice);
    if (modelVault) registerRuntimeModels(app, workspaceDb, providers, modelVault, webSearchRegistry);
    registerTasks(app, workspaceDb, providers, shops, retryProductImageTask);
    registerSchedules(app, workspaceDb, providers, loopbackOnly && Boolean(stateDir));
  }
  return app;
}
