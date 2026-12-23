import { deliverReview, registerDeliveries } from './ops-delivery.js';
import { approvedRoute } from './ops-approvals.js';
import { ApiError, array, bool, choice, integer, object, route, text, uuid } from '../http.js';
import { destinationFields, intake } from '../knowledge-bridge.js';
import { currentOpsSources, grounded, knowledgeFields, listingFields, safeReview } from './ops-knowledge.js';
import { CS_PLATFORMS, getCsShop, readCsShopCredentials } from '../cs/cs-shop-store.js';
import { PddHttpClient } from '../cs/pdd-http.js';
import { fetchDouyinReviews, submitDouyinReviewReply } from './ops-douyin-review.js';
import { checkInviteCopy, collectPlatformInvites, describeInviteRules, draftInviteWithAi, sendInviteMessage } from './ops-invite-engine.js';
import { extractSellingPointsWithAi, optimizeSkusWithAi, optimizeTitleWithAi } from './ops-listing-ai.js';
import { AD_PLATFORM_LIMITS, createPddAdClient, diagnoseAdsWithAi } from './ops-pdd-ads.js';
import { PddSaturnApi } from './ops-pdd-review.js';
import { analyzeMaliciousReview, generateOpsReviewReply } from './ops-review-ai.js';
import {
  getOpsInvite, getOpsReview, listOpsHistory, listOpsInvites, listOpsReviews,
  markInvitesReviewedByOrders,
  recordOpsHistory, saveOpsReviewDraft, saveOpsReviewReportAnalysis, updateOpsInviteContent, upsertOpsReviews,
} from './ops-store.js';

export function registerOpsRoutes(app, db, {
  vault, providers, fetchImpl = globalThis.fetch, wsFactory,
  pddAdFactory, pddSaturnFactory, douyinReviewApi, inviteSendDeps = {},
}) {
  const common = { manager: true, feature: 'operations', tags: ['AI Operations'] };
  const saturnFor = (shop, creds) => pddSaturnFactory
    ? pddSaturnFactory(shop, creds)
    : new PddSaturnApi(new PddHttpClient({ shopId: shop.id, userId: shop.platformUserId, cookies: creds.cookiesMap, fetchImpl }));
  const adFor = (shop, creds) => pddAdFactory
    ? pddAdFactory(shop, creds)
    : createPddAdClient({ cookieHeader: creds.cookieHeader, fetchImpl });

  async function requireCreds(workspaceId, shopId, platformFilter = null) {
    const shop = await getCsShop(db, workspaceId, shopId);
    if (platformFilter && shop.platform !== platformFilter) {
      throw new ApiError(400, 'UNSUPPORTED_PLATFORM', `该能力当前仅支持 ${platformFilter} 平台店铺`);
    }
    const creds = await readCsShopCredentials(db, vault, workspaceId, shopId);
    if (!creds.count) throw new ApiError(409, 'SHOP_NOT_LOGGED_IN', '请先在「AI客服 → 三平台店铺」完成该店登录或导入 Cookie');
    return { shop, creds };
  }

  registerDeliveries(app,db);
  // ── 1. Reviews & AI Reply / Malicious Report ──
  route(app, 'GET', '/v1/ops/reviews', {
    ...common,
    querystring: object({ shopId: uuid, platform: choice(...CS_PLATFORMS), minScore: integer(1, 5), maxScore: integer(1, 5), unrepliedOnly: bool, repliedOnly: bool, limit: integer(1, 300) }, []),
  }, async req => {
    const items=await listOpsReviews(db,req.context.workspaceId,req.query);
    for (const [i,value] of items.entries()) items[i]=await safeReview(db,req.context,value);
    return {items};
  });

  route(app, 'POST', '/v1/ops/reviews/sync', {
    ...common,
    body: object({ shopId: uuid, scores: array(integer(1, 5), 5), pageNo: integer(1, 50) }, ['shopId']),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId);
    if (shop.platform === 'qianniu') throw new ApiError(400, 'UNSUPPORTED_PLATFORM', '千牛评价拉取请通过已收货邀评通道跟进，评价同步支持拼多多与抖店');
    let synced = { items: [], total: 0 };
    if (shop.platform === 'pdd') {
      synced = await saturnFor(shop, creds).getReviewsList({ pageNo: req.body.pageNo ?? 1, pageSize: 20, descScore: req.body.scores ?? ['1', '2', '3', '4', '5'] });
    } else {
      const api = douyinReviewApi ?? { fetch: fetchDouyinReviews };
      synced = await api.fetch(creds.cookieHeader, { page: (req.body.pageNo ?? 1) - 1, pageSize: 20, fetchImpl });
    }
    const stats = await upsertOpsReviews(db, req.context.workspaceId, shop.id, shop.platform, synced.items);
    await markInvitesReviewedByOrders(db, shop.id, synced.items.map(r => r.orderSn));
    return { shopId: shop.id, platform: shop.platform, total: synced.total, ...stats };
  });

  route(app, 'POST', '/v1/ops/reviews/:id/draft-reply', {
    ...common, params: object({ id: uuid }), body: object({ ...knowledgeFields,modelId: text(120, 0) }, []),
  }, async req => {
    const review = await getOpsReview(db, req.context.workspaceId, req.params.id);
    const shop = await getCsShop(db, req.context.workspaceId, review.shopId);
    const res = await grounded(db,req,evidence=>generateOpsReviewReply(providers, {evidence,
      workspaceId: req.context.workspaceId, modelId: req.body?.modelId || shop.settings?.modelId, review, shopName: shop.shopName,
    }),review);
    const saved = await saveOpsReviewDraft(db, req.context.workspaceId, review.id, res.text,res.sources);
    return { ...res, review: saved };
  });

  route(app, 'POST', '/v1/ops/reviews/:id/reply', {
    ...common, params: object({ id: uuid }), body: object({ content: text(500, 1) }),
  }, async req => {
    const review = await getOpsReview(db, req.context.workspaceId, req.params.id);
    if(review.aiDraft && review.aiDraft.trim()===req.body.content.trim() &&
       !await currentOpsSources(db,req.context,review.knowledgeSources))
      throw new ApiError(409,'OPS_KNOWLEDGE_CHANGED','原回复依据已失效，请重新生成。');
    const { shop, creds } = await requireCreds(req.context.workspaceId, review.shopId);
    const updated=await deliverReview({db,req,shop,review,kind:'reply',content:req.body.content,
      send:()=>shop.platform==='pdd' ? saturnFor(shop,creds).submitReviewReply({reviewId:review.reviewId,content:req.body.content,goodsId:review.goodsId})
        : (douyinReviewApi ?? {submit:submitDouyinReviewReply}).submit(creds.cookieHeader,{commentIds:[review.reviewId],reply:req.body.content,fetchImpl})});
    return { ok: true, review: await safeReview(db,req.context,updated) };
  });

  route(app, 'POST', '/v1/ops/reviews/:id/analyze-report', {
    ...common, params: object({ id: uuid }), body: object({ modelId: text(120, 0) }, []),
  }, async req => {
    const review = await getOpsReview(db, req.context.workspaceId, req.params.id);
    const shop = await getCsShop(db, req.context.workspaceId, review.shopId);
    const analysis = await analyzeMaliciousReview(providers, {
      workspaceId: req.context.workspaceId, modelId: req.body?.modelId || shop.settings?.modelId, review,
    });
    const updated = await saveOpsReviewReportAnalysis(db, req.context.workspaceId, review.id, analysis);
    return { analysis, review: await safeReview(db,req.context,updated) };
  });

  approvedRoute(app, db, 'POST', '/v1/ops/reviews/:id/report', {
    ...common, params: object({ id: uuid }), body: object({ reportType: choice('1', '2', '3', '8'), describes: text(500, 1) }),
  }, async req => {
    const review = await getOpsReview(db, req.context.workspaceId, req.params.id);
    const { shop, creds } = await requireCreds(req.context.workspaceId, review.shopId, 'pdd');
    const updated=await deliverReview({db,req,shop,review,kind:'report',send:()=>saturnFor(shop,creds).reportReview({
      reviewId:review.reviewId, reportType:req.body.reportType, describes:req.body.describes })});
    return { ok: true, review: await safeReview(db,req.context,updated) };
  });

  // ── 2. PDD Promotion Ads Monitor & Controls ──
  route(app, 'POST', '/v1/ops/ads/overview', {
    ...common, body: object({ shopId: uuid, beginDate: text(20, 8), endDate: text(20, 8) }),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    const ad = adFor(shop, creds);
    const [overview, listRes, advertiser, reportRes] = await Promise.all([
      ad.getAccountOverview(),
      ad.listPromotions({ beginDate: req.body.beginDate, endDate: req.body.endDate, pageNumber: 1, pageSize: 50 }),
      typeof ad.getAdvertiserInfo === 'function' ? ad.getAdvertiserInfo().catch(() => null) : Promise.resolve(null),
      typeof ad.getHourlyReport === 'function' && shop.platformShopId
        ? ad.getHourlyReport({ entityId: shop.platformShopId, startDate: req.body.beginDate, endDate: req.body.endDate }).catch(() => ({ hourly: [] }))
        : Promise.resolve({ hourly: [] }),
    ]);
    return {
      shopId: shop.id,
      shopName: shop.shopName,
      advertiser,
      overview,
      hourly: reportRes?.hourly ?? [],
      limits: AD_PLATFORM_LIMITS,
      ...listRes,
    };
  });

  route(app, 'POST', '/v1/ops/ads/diagnose', {
    ...common, body: object({ shopId: uuid, beginDate: text(20, 8), endDate: text(20, 8), modelId: text(120, 0) }, ['shopId', 'beginDate', 'endDate']),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    const ad = adFor(shop, creds);
    const [overview, listRes] = await Promise.all([
      ad.getAccountOverview(),
      ad.listPromotions({ beginDate: req.body.beginDate, endDate: req.body.endDate, pageNumber: 1, pageSize: 30 }),
    ]);
    const diagnosis = await diagnoseAdsWithAi(providers, {
      workspaceId: req.context.workspaceId, modelId: req.body.modelId || shop.settings?.modelId,
      overview, promotions: listRes.promotions, summary: listRes.summary,
    });
    await recordOpsHistory(db, req.context.workspaceId, { shopId: shop.id, platform: 'pdd', kind: 'ads-diagnosis', inputData: { beginDate: req.body.beginDate, endDate: req.body.endDate }, outputData: diagnosis });
    return { diagnosis, overview, summary: listRes.summary };
  });

  approvedRoute(app, db, 'POST', '/v1/ops/ads/update-budget', {
    ...common, body: object({ shopId: uuid, adId: text(64, 1), maxCostYuan: { type: 'number', minimum: 1, maximum: 500000 } }),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    return adFor(shop, creds).updateMaxCost(req.body.adId, req.body.maxCostYuan);
  });

  approvedRoute(app, db, 'POST', '/v1/ops/ads/update-bid', {
    ...common,
    body: object({
      shopId: uuid,
      adId: text(64, 1),
      targetRoi: { type: 'number', minimum: 0.1, maximum: 100 },
      items: array(object({ adId: text(64, 1), targetRoi: { type: 'number', minimum: 0.1, maximum: 100 } }), 30),
    }, ['shopId']),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    const items = Array.isArray(req.body.items) && req.body.items.length
      ? req.body.items
      : (req.body.adId && req.body.targetRoi != null ? [{ adId: req.body.adId, targetRoi: req.body.targetRoi }] : []);
    if (!items.length) throw new ApiError(400, 'INVALID_BID_PAYLOAD', '请提供计划 ID 与目标 ROI');
    return adFor(shop, creds).batchUpdateBid(items);
  });

  approvedRoute(app, db, 'POST', '/v1/ops/ads/update-status', {
    ...common, body: object({ shopId: uuid, adIds: array(text(64, 1), 30), running: bool }),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    return adFor(shop, creds).batchUpdateStatus(req.body.adIds, req.body.running);
  });

  approvedRoute(app, db, 'POST', '/v1/ops/ads/create', {
    ...common, body: object({ shopId: uuid, goodsId: text(64, 1), maxCostYuan: { type: 'number', minimum: 1, maximum: 500000 }, targetRoi: { type: 'number', minimum: 0.1, maximum: 100 } }),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    return adFor(shop, creds).batchCreate(req.body);
  });

  // ── 3. Compliant Invite-Review Engine ──
  route(app, 'GET', '/v1/ops/invites', {
    ...common, querystring: object({ shopId: uuid, status: choice('pending', 'sending', 'sent', 'failed', 'reviewed', 'skipped'), limit: integer(1, 300) }, []),
  }, async req => ({ items: await listOpsInvites(db, req.context.workspaceId, req.query), rules: describeInviteRules() }));

  route(app, 'POST', '/v1/ops/invites/collect', {
    ...common, body: object({ shopId: uuid }),
  }, async req => {
    const shop = await getCsShop(db, req.context.workspaceId, req.body.shopId);
    return collectPlatformInvites({ db, vault, workspaceId: req.context.workspaceId, shop, fetchImpl });
  });

  route(app, 'POST', '/v1/ops/invites/check-copy', {
    ...common, body: object({ content: text(1000, 0), strict: bool }, ['content']),
  }, async req => checkInviteCopy(req.body.content, req.body.strict !== false));

  route(app, 'POST', '/v1/ops/invites/:id/draft', {
    ...common, params: object({ id: uuid }), body: object({ template: text(500, 0), modelId: text(120, 0) }, []),
  }, async req => {
    const invite = await getOpsInvite(db, req.context.workspaceId, req.params.id);
    const shop = await getCsShop(db, req.context.workspaceId, invite.shopId);
    const res = await draftInviteWithAi(providers, {
      workspaceId: req.context.workspaceId, modelId: req.body?.modelId || shop.settings?.modelId,
      invite, shopName: shop.shopName, template: req.body?.template || '',
    });
    const updated = await updateOpsInviteContent(db, req.context.workspaceId, invite.id, res.text);
    return { ...res, invite: updated };
  });

  route(app, 'POST', '/v1/ops/invites/:id/send', {
    ...common, params: object({ id: uuid }), body: object({ content: text(500, 1), dailyLimit: integer(1, 200) }, ['content']),
  }, async req => {
    const invite = await getOpsInvite(db, req.context.workspaceId, req.params.id);
    const shop = await getCsShop(db, req.context.workspaceId, invite.shopId);
    return sendInviteMessage({
      db, req, vault, workspaceId: req.context.workspaceId, shop, invite,
      content: req.body.content, dailyLimit: req.body.dailyLimit ?? 30, fetchImpl, wsFactory, ...inviteSendDeps,
    });
  });

  // ── 4. AI Listing Optimizer + Sync to CS Knowledge ──
  route(app, 'POST', '/v1/ops/listing/optimize-title', {
    ...common, body: object({ ...listingFields, currentTitle: text(200, 0), sellingPoints: text(2000, 0), category: text(120, 0), modelId: text(120, 0) }, ['productName']),
  }, async req => {
    const res = await grounded(db,req,evidence=>optimizeTitleWithAi(providers, { workspaceId: req.context.workspaceId, ...req.body,evidence }));
    await recordOpsHistory(db, req.context.workspaceId, { shopId: req.body.shopId ?? null, kind: 'title', inputData: { productName: req.body.productName, currentTitle: req.body.currentTitle }, outputData: res });
    return res;
  });

  route(app, 'POST', '/v1/ops/listing/optimize-skus', {
    ...common, body: object({ ...listingFields, basePrice: { type: 'number', minimum: 1.5, maximum: 500000 }, splitCount: integer(1, 20), sellingPoints: text(2000, 0), modelId: text(120, 0) }, ['productName']),
  }, async req => {
    const res = await grounded(db,req,evidence=>optimizeSkusWithAi(providers, { workspaceId: req.context.workspaceId, ...req.body,evidence }));
    await recordOpsHistory(db, req.context.workspaceId, { shopId: req.body.shopId ?? null, kind: 'sku', inputData: { productName: req.body.productName }, outputData: res });
    return res;
  });

  route(app, 'POST', '/v1/ops/listing/selling-points', {
    ...common, body: object({ ...listingFields, materialSpecs: text(3000, 0), usageSteps: text(2000, 0), scenarios: text(2000, 0), modelId: text(120, 0) }, ['productName']),
  }, async req => {
    const res = await grounded(db,req,evidence=>extractSellingPointsWithAi(providers, { workspaceId: req.context.workspaceId, ...req.body,evidence }));
    await recordOpsHistory(db, req.context.workspaceId, { shopId: req.body.shopId ?? null, kind: 'selling-points', inputData: { productName: req.body.productName }, outputData: res });
    return res;
  });

  route(app, 'POST', '/v1/ops/listing/sync-kb', {
    ...common, body: object({ ...destinationFields, platform: choice(...CS_PLATFORMS), title: text(200, 1), content: text(8000, 1) }, ['platform', 'title', 'content']),
  }, async (req, reply) => {
    const result=await db.transaction(async tx=>{
      const saved=await intake(tx,req,'listing',req.body);
      await recordOpsHistory(tx,req.context.workspaceId,{shopId:req.body.shopId??null,
        platform:req.body.platform,kind:'sync-kb',syncedToKb:saved.active,
        outputData:{knowledgeId:saved.entry.id,documentId:saved.documentId,status:saved.status}});
      return saved;
    });
    reply.code(201);
    return result;
  });

  route(app, 'GET', '/v1/ops/history', {
    ...common, querystring: object({ kind: text(40, 0), limit: integer(1, 200) }, []),
  }, async req => {
    const items=await listOpsHistory(db,req.context.workspaceId,req.query);
    for (const item of items) {
      if (!await currentOpsSources(db,req.context,item.outputData?.sources))
        item.outputData={knowledgeExpired:true};
    }
    return {items};
  });
}
