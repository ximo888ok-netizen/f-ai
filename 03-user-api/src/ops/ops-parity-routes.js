import { deliverReview } from './ops-delivery.js';
import { approvedRoute } from './ops-approvals.js';
import { invokeCsChat, sanitizeModelReply } from '../cs/cs-llm-bridge.js';
import { CS_PLATFORMS, getCsShop, readCsShopCredentials } from '../cs/cs-shop-store.js';
import { ApiError, array, bool, choice, integer, object, route, text, uuid } from '../http.js';
import { checkInviteCopy, sendInviteMessage } from './ops-invite-engine.js';
import { createPddEnrollClient, assertEnrollmentReceipts } from './ops-pdd-enroll.js';
import {
  addInviteBlacklist, createInviteTemplate, deleteInviteTemplate, getOpsDeckSnapshot,
  listEnrollRecords, listInviteBlacklist, listInviteTemplates, listKolDarens,
  listReviewSchedules, recordEnrollResults, removeInviteBlacklist, updateKolDaren,
  upsertKolDaren, upsertReviewSchedule,
} from './ops-parity-store.js';
import { PddSaturnApi } from './ops-pdd-review.js';
import { generateOpsReviewReply } from './ops-review-ai.js';
import { getOpsInvite, getOpsReview, markOpsInviteStatus, saveOpsReviewDraft } from './ops-store.js';
import { grounded, knowledgeFields } from './ops-knowledge.js';
import { PddHttpClient } from '../cs/pdd-http.js';
import { submitDouyinReviewReply } from './ops-douyin-review.js';
import { audit } from '../merchant-audit.js';
import { registerOpsScheduler, timingFields } from './ops-scheduler.js';

export function registerOpsParityRoutes(app, db, {
  vault, providers, fetchImpl = globalThis.fetch, wsFactory,
  pddSaturnFactory, pddEnrollFactory, douyinReviewApi, inviteSendDeps = {},
}) {
  const common = { manager: true, feature: 'operations', tags: ['AI Operations Parity'] };
  const saturnFor = (shop, creds) => pddSaturnFactory
    ? pddSaturnFactory(shop, creds)
    : new PddSaturnApi(new PddHttpClient({ shopId: shop.id, userId: shop.platformUserId, cookies: creds.cookiesMap, fetchImpl }));
  const enrollFor = (shop, creds) => pddEnrollFactory
    ? pddEnrollFactory(shop, creds)
    : createPddEnrollClient({ shopId: shop.id, userId: shop.platformUserId, cookies: creds.cookiesMap, fetchImpl });

  async function requireCreds(workspaceId, shopId, platformFilter = null) {
    const shop = await getCsShop(db, workspaceId, shopId);
    if (platformFilter && shop.platform !== platformFilter) throw new ApiError(400, 'UNSUPPORTED_PLATFORM', `仅支持 ${platformFilter} 平台`);
    const creds = await readCsShopCredentials(db, vault, workspaceId, shopId);
    if (!creds.count) throw new ApiError(409, 'SHOP_NOT_LOGGED_IN', '请先在「店铺管理」完成该店登录');
    return { shop, creds };
  }

  // ── Command Deck (Per-Platform Isolated) ──
  route(app, 'GET', '/v1/ops/deck', {
    ...common, querystring: object({ platform: choice(...CS_PLATFORMS) }, []),
  }, async req => getOpsDeckSnapshot(db, req.context.workspaceId, req.query.platform || 'pdd'));

  // ── PDD Activity Enrollment ──
  route(app, 'GET', '/v1/ops/enroll/products', {
    ...common, querystring: object({ shopId: uuid, page: integer(1, 50) }, ['shopId']),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.query.shopId, 'pdd');
    return { items: await enrollFor(shop, creds).listProducts(req.query.page ?? 1, 50) };
  });

  route(app, 'POST', '/v1/ops/enroll/prices', {
    ...common, body: object({ shopId: uuid, activityId: text(32, 1), goodsIds: array(text(32, 1), 50) }),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    const c = enrollFor(shop, creds);
    const [detail, rules] = await Promise.all([c.getActivityDetail(req.body.activityId).catch(() => ({ detail: {} })), c.fetchRules(req.body.activityId, req.body.goodsIds)]);
    return { detail: detail.detail || {}, goodsRules: rules.map(r => ({ goodsId: r.goodsId, skus: r.skus })) };
  });

  route(app, 'POST', '/v1/ops/enroll/pre-check', {
    ...common, body: object({ shopId: uuid, activityId: text(32, 1), goodsIds: array(text(32, 1), 50) }),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    const res = await enrollFor(shop, creds).preCheck(req.body.activityId, req.body.goodsIds);
    return { passed: res.passed, canEnrollGoods: res.canEnrollGoods, warnings: res.warnings };
  });

  approvedRoute(app, db, 'POST', '/v1/ops/enroll/execute', {
    ...common, body: object({ shopId: uuid, activityId: text(32, 1), activityName: text(160, 0), goodsIds: array(text(32, 1), 50), priceMap: { type: 'object', additionalProperties: { type: 'number', minimum: 0 } } }, ['shopId', 'activityId', 'goodsIds']),
  }, async req => {
    const { shop, creds } = await requireCreds(req.context.workspaceId, req.body.shopId, 'pdd');
    const client = enrollFor(shop, creds);
    const checked = await client.preCheck(req.body.activityId,req.body.goodsIds);
    if (!checked.passed || !req.body.goodsIds.every(id=>checked.canEnrollGoods?.includes(id))) {
      return {success:false,successList:[],failList:req.body.goodsIds.map(goodsId=>({goodsId,message:'报名资格已变化，未提交'}))};
    }
    const result = await client.executeEnroll(req.body.activityId, req.body.goodsIds, req.body.priceMap);
    assertEnrollmentReceipts(req.body.goodsIds, result);
    const logRows = [
      ...(result.successList || []).map(x => ({ goodsId: x.goodsId, enrollPrice: Number(req.body.priceMap?.[x.goodsId] ?? 0), status: 'succeeded', message: '报名成功' })),
      ...(result.failList || []).map(x => ({ goodsId: x.goodsId, enrollPrice: Number(req.body.priceMap?.[x.goodsId] ?? 0), status: 'failed', message: x.message })),
    ];
    await recordEnrollResults(db, req.context.workspaceId, shop.id, req.body.activityId, req.body.activityName || '', logRows);
    return result;
  });

  route(app, 'GET', '/v1/ops/enroll/records', {
    ...common, querystring: object({ shopId: uuid, limit: integer(1, 200) }, []),
  }, async req => ({ items: await listEnrollRecords(db, req.context.workspaceId, req.query) }));

  // ── Reviews Batch & Schedules ──
  approvedRoute(app, db, 'POST', '/v1/ops/reviews/batch-report', {
    ...common, body: object({ ids: array(uuid, 50), reportType: choice('1', '2', '3', '8'), describes: text(500, 1) }),
  }, async req => {
    const results = [];
    for (const id of req.body.ids) {
      try {
        const rev = await getOpsReview(db, req.context.workspaceId, id);
        const { shop, creds } = await requireCreds(req.context.workspaceId, rev.shopId, 'pdd');
        await deliverReview({db,req,shop,review:rev,kind:'report',send:()=>saturnFor(shop,creds).reportReview({
          reviewId:rev.reviewId, reportType:req.body.reportType, describes:req.body.describes })});
        results.push({ id, ok: true, message: '举报成功' });
      } catch { results.push({id,ok:false,uncertain:true,message:'请核对平台回执'}); }
    }
    return { results, succeeded: results.filter(x => x.ok).length, failed: results.filter(x => !x.ok).length };
  });

  route(app, 'POST', '/v1/ops/reviews/batch-draft', {
    ...common, body: object({ ids: array(uuid, 30), knowledgeBaseIds:knowledgeFields.knowledgeBaseIds },['ids']),
  }, async req => {
    const results = [];
    for (const id of req.body.ids) {
      try {
        const review = await getOpsReview(db, req.context.workspaceId, id);
        const shop = await getCsShop(db, req.context.workspaceId, review.shopId);
        const res = await grounded(db,req,evidence=>generateOpsReviewReply(providers, {
          workspaceId:req.context.workspaceId,modelId:shop.settings?.modelId,review,shopName:shop.shopName,evidence,
        }),review);
        await saveOpsReviewDraft(db, req.context.workspaceId, id, res.text,res.sources);
        results.push({id,ok:true,text:res.text,sources:res.sources});
      } catch (err) { results.push({ id, ok: false, message: err instanceof Error ? err.message : '失败' }); }
    }
    return { results };
  });

  route(app, 'POST', '/v1/ops/reviews/batch-reply', {
    ...common, body: object({ items: array(object({ id: uuid, content: text(500, 1) }), 30) }),
  }, async req => {
    if (new Set(req.body.items.map(it=>it.id.toLowerCase())).size!==req.body.items.length) throw new ApiError(400,'DUPLICATE_TARGET','回评目标重复。');
    const results = [];
    for (const it of req.body.items) {
      try {
        const rev = await getOpsReview(db, req.context.workspaceId, it.id);
        const { shop, creds } = await requireCreds(req.context.workspaceId, rev.shopId);
        await deliverReview({db,req,shop,review:rev,kind:'reply',content:it.content,
          send:()=>shop.platform==='pdd' ? saturnFor(shop,creds).submitReviewReply({reviewId:rev.reviewId,content:it.content,goodsId:rev.goodsId})
            : (douyinReviewApi ?? {submit:submitDouyinReviewReply}).submit(creds.cookieHeader,{commentIds:[rev.reviewId],reply:it.content,fetchImpl})});
        results.push({ id: it.id, ok: true });
      } catch (err) { results.push({ id: it.id, ok: false, message: err instanceof Error ? err.message : '失败' }); }
    }
    return { results, succeeded: results.filter(x => x.ok).length };
  });

  registerOpsScheduler(app, db);
  route(app, 'GET', '/v1/ops/reviews/schedules', {
    ...common, querystring: object({ shopId: uuid }, []),
  }, async req => ({ items: await listReviewSchedules(db, req.context.workspaceId, req.query) }));

  route(app, 'POST', '/v1/ops/reviews/schedules', {
    ...common, body: object({ shopId: uuid, mode: choice('scheduled', 'ai'), ...timingFields,
      reportType: choice('1', '2', '3', '8'), template: text(500, 0) }, ['shopId', 'mode']),
  }, req => db.transaction(async tx => {
    const { workspaceId, accountId } = req.context;
    await getCsShop(tx, workspaceId, req.body.shopId);
    const schedule = await upsertReviewSchedule(tx, workspaceId, req.body, accountId);
    const { shopId, mode, dailyTime, timezone, enabled } = schedule;
    await audit(tx, req, 'workspace', 'ops.review.schedule', schedule.id, { shopId, mode, dailyTime, timezone, enabled });
    return { schedule, delivery: 'manual-review-only' };
  }));

  // ── Invites Templates, Blacklist, Skip & Batch ──
  route(app, 'GET', '/v1/ops/invite-templates', {
    ...common, querystring: object({ platform: choice('all', ...CS_PLATFORMS) }, []),
  }, async req => ({ items: await listInviteTemplates(db, req.context.workspaceId, req.query) }));

  route(app, 'POST', '/v1/ops/invite-templates', {
    ...common, body: object({ platform: choice('all', ...CS_PLATFORMS), name: text(80, 1), content: text(500, 8) }, ['name', 'content']),
  }, async (req, reply) => {
    const verdict = checkInviteCopy(req.body.content, true);
    if (!verdict.ok) throw new ApiError(400, 'COMPLIANCE_FAILED', verdict.violations.join('、'));
    reply.code(201);
    return { template: await createInviteTemplate(db, req.context.workspaceId, req.body), warnings: verdict.warnings };
  });

  route(app, 'DELETE', '/v1/ops/invite-templates/:id', { ...common, params: object({ id: uuid }) }, async req => {
    await deleteInviteTemplate(db, req.context.workspaceId, req.params.id);
    return { deleted: true };
  });

  route(app, 'GET', '/v1/ops/invite-blacklist', {
    ...common, querystring: object({ shopId: uuid }, []),
  }, async req => ({ items: await listInviteBlacklist(db, req.context.workspaceId, req.query) }));

  route(app, 'POST', '/v1/ops/invite-blacklist', {
    ...common, body: object({ shopId: uuid, buyerUid: text(120, 1), buyerNick: text(120, 0), reason: text(300, 0) }, ['shopId', 'buyerUid']),
  }, async (req, reply) => {
    const shop = await getCsShop(db, req.context.workspaceId, req.body.shopId);
    reply.code(201);
    return { entry: await addInviteBlacklist(db, req.context.workspaceId, { ...req.body, platform: shop.platform }) };
  });

  route(app, 'DELETE', '/v1/ops/invite-blacklist/:id', { ...common, params: object({ id: uuid }) }, async req => {
    await removeInviteBlacklist(db, req.context.workspaceId, req.params.id);
    return { deleted: true };
  });

  route(app, 'POST', '/v1/ops/invites/:id/skip', { ...common, params: object({ id: uuid }) }, async req => ({
    invite: await markOpsInviteStatus(db, req.context.workspaceId, req.params.id, { status: 'skipped' }),
  }));

  route(app, 'POST', '/v1/ops/invites/batch-send', {
    ...common, body: object({ ids: array(uuid, 30), content: text(500, 0), dailyLimit: integer(1, 200) }, ['ids']),
  }, async req => {
    if (new Set(req.body.ids.map(id=>id.toLowerCase())).size!==req.body.ids.length) throw new ApiError(400,'DUPLICATE_TARGET','邀评目标重复。');
    const results = [];
    for (const id of req.body.ids) {
      try {
        const inv = await getOpsInvite(db, req.context.workspaceId, id);
        const shop = await getCsShop(db, req.context.workspaceId, inv.shopId);
        const content = req.body.content?.trim() || inv.content || '';
        if (!content) throw new Error('缺少邀评文案');
        await sendInviteMessage({ db, req, vault, workspaceId: req.context.workspaceId, shop, invite: inv, content, dailyLimit: req.body.dailyLimit ?? 30, fetchImpl, wsFactory, ...inviteSendDeps });
        results.push({ id, ok: true });
      } catch (err) { results.push({ id, ok: false, message: err instanceof Error ? err.message : '发送失败' }); }
    }
    return { results, succeeded: results.filter(x => x.ok).length, failed: results.filter(x => !x.ok).length };
  });

  // ── Douyin KOL Outreach ──
  route(app, 'GET', '/v1/ops/kol/darens', {
    ...common, querystring: object({ shopId: uuid, status: choice('none', 'revealed', 'added', 'skipped', 'failed') }, []),
  }, async req => ({ items: await listKolDarens(db, req.context.workspaceId, req.query) }));

  route(app, 'POST', '/v1/ops/kol/darens', {
    ...common, body: object({ shopId: uuid, darenUid: text(120, 1), nickname: text(120, 1), douyinId: text(120, 0), fansCount: integer(0, 100000000), category: text(120, 0), wechat: text(120, 0), notes: text(500, 0) }, ['shopId', 'darenUid', 'nickname']),
  }, async (req, reply) => {
    await requireCreds(req.context.workspaceId, req.body.shopId, 'douyin');
    reply.code(201);
    return { daren: await upsertKolDaren(db, req.context.workspaceId, req.body) };
  });

  route(app, 'PATCH', '/v1/ops/kol/darens/:id', {
    ...common, params: object({ id: uuid }), body: object({ status: choice('none', 'revealed', 'added', 'skipped', 'failed'), wechat: text(120, 0), phone: text(60, 0), pitchDraft: text(1500, 0), notes: text(500, 0) }, []),
  }, async req => ({ daren: await updateKolDaren(db, req.context.workspaceId, req.params.id, req.body) }));

  route(app, 'POST', '/v1/ops/kol/draft-pitch', {
    ...common, body: object({ darenId: uuid, productName: text(120, 1), commission: text(60, 0) }, ['darenId', 'productName']),
  }, async req => {
    const items = await listKolDarens(db, req.context.workspaceId);
    const daren = items.find(x => x.id === req.body.darenId);
    if (!daren) throw new ApiError(404, 'NOT_FOUND', '找不到达人记录');
    const resp = await invokeCsChat(providers, {
      workspaceId: req.context.workspaceId,
      messages: [
        { role: 'system', content: '你是抖店精选联盟商务总监，请为达人撰写120字以内真诚建联邀请，突出样品寄送、佣金亮点与配合度。' },
        { role: 'user', content: `达人：${daren.nickname}，粉丝：${daren.fansCount}，类目：${daren.category || '不限'}，合作商品：${req.body.productName}，佣金：${req.body.commission || '行业优厚佣金'}` },
      ],
    });
    const pitch = sanitizeModelReply(resp.text).slice(0, 800);
    return { pitch, daren: await updateKolDaren(db, req.context.workspaceId, daren.id, { pitchDraft: pitch }) };
  });
}
