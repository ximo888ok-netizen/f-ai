import { ApiError, bool, choice, freeObject, object, route, text, uuid } from '../http.js';
import {
  CS_PLATFORMS, deleteCsShop, getCsShop, listCsShops, logoutCsShop, markCsShopStatus,
  parseCookieInput, readCsShopCredentials, updateCsShopSettings, upsertCsShop,
} from './cs-shop-store.js';
import { PddAccountMonitor } from './pdd-cs-api.js';
import { PddHttpClient, verifyPddCookies } from './pdd-http.js';
import { verifyDouyinCookies } from './douyin-verify.js';
import { verifyQianniuCookies } from './qianniu-verify.js';

const platformChoice = choice(...CS_PLATFORMS);

function defaultVerifiers(custom = {}) {
  return {
    pdd: custom.pdd ?? verifyPddCookies,
    douyin: custom.douyin ?? verifyDouyinCookies,
    qianniu: custom.qianniu ?? verifyQianniuCookies,
  };
}

export function registerCsShopRoutes(app, db, { vault, loginManager, scanManager = null, verifiers: customVerifiers = {}, fetchImpl = globalThis.fetch, csRuntime }) {
  const base = '/v1/cs/shops';
  const common = { manager: true, feature: 'customer-service', tags: ['CS platforms'] };
  const roleChoice = choice('cs', 'ops');
  const verifiers = defaultVerifiers(customVerifiers);

  route(app, 'GET', base, {
    ...common,
    querystring: object({ platform: platformChoice }, []),
  }, async req => ({
    items: await listCsShops(db, req.context.workspaceId, req.query.platform ?? null),
    platforms: CS_PLATFORMS,
  }));

  route(app, 'POST', base + '/import-cookie', {
    ...common,
    body: object({
      platform: platformChoice,
      cookieText: text(32768, 1),
      shopId: uuid,
      accountRole: roleChoice,
      shopName: text(120, 0),
      accountName: text(120, 0),
    }, ['platform', 'cookieText']),
  }, async (req, reply) => {
    const parsed = parseCookieInput(req.body.cookieText);
    let identity;
    try {
      identity = await verifiers[req.body.platform](parsed.cookieList, { fallbackShopName: req.body.shopName ?? '' });
    } catch (err) {
      throw new ApiError(422, 'SHOP_AUTH_FAILED', err instanceof Error ? err.message : '店铺凭据校验失败');
    }
    const shop = await upsertCsShop(db, vault, req.context.workspaceId, {
      shopId: req.body.shopId,
      platform: req.body.platform,
      platformShopId: identity.platformShopId,
      shopName: req.body.shopName?.trim() || identity.shopName,
      shopLogo: identity.shopLogo ?? '',
      accountName: req.body.accountName?.trim() || identity.accountName,
      platformUserId: identity.platformUserId,
      accountRole: req.body.accountRole ?? 'cs',
      cookies: parsed.cookieList,
      status: 'logged_in',
    });
    reply.code(201);
    return { shop };
  });

  route(app, 'POST', base + '/login/start', {
    ...common,
    body: object({
      platform: platformChoice,
      shopId: uuid,
      accountRole: roleChoice,
      username: text(120, 0),
      password: text(200, 0),
    }, ['platform']),
  }, async (req, reply) => {
    if (req.body.shopId) await getCsShop(db, req.context.workspaceId, req.body.shopId);
    try {
      const session = await loginManager.startLogin({
        workspaceId: req.context.workspaceId,
        platform: req.body.platform,
        shopId: req.body.shopId,
        accountRole: req.body.accountRole ?? 'cs',
        username: req.body.username ?? '',
        password: req.body.password ?? '',
      });
      reply.code(202);
      return session;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(400, 'LOGIN_LAUNCH_FAILED', err instanceof Error ? err.message : '无法启动登录浏览器');
    }
  });

  route(app, 'POST', base + '/login/:sessionId/sms', {
    ...common,
    params: object({ sessionId: uuid }),
    body: object({ smsCode: text(16, 4) }),
  }, async req => loginManager.submitSmsCode(req.context.workspaceId, req.params.sessionId, req.body.smsCode));

  route(app, 'POST', base + '/pdd/qrcode', {
    ...common,
    body: object({ accountRole: roleChoice, shopId: uuid }, []),
  }, async (req, reply) => {
    if (!scanManager) throw new ApiError(501, 'SCAN_UNAVAILABLE', '当前服务未开启扫码登录');
    if (req.body?.shopId) await getCsShop(db, req.context.workspaceId, req.body.shopId);
    reply.code(201);
    return scanManager.startScan({
      workspaceId: req.context.workspaceId,
      accountRole: req.body?.accountRole ?? 'cs',
      shopId: req.body?.shopId ?? null,
    });
  });

  route(app, 'GET', base + '/pdd/qrcode/:scanId', {
    ...common,
    params: object({ scanId: uuid }),
  }, async req => {
    if (!scanManager) throw new ApiError(501, 'SCAN_UNAVAILABLE', '当前服务未开启扫码登录');
    return scanManager.pollScan(req.context.workspaceId, req.params.scanId);
  });

  route(app, 'POST', base + '/pdd/qrcode/:scanId/cancel', {
    ...common,
    params: object({ scanId: uuid }),
  }, async req => {
    if (!scanManager) throw new ApiError(501, 'SCAN_UNAVAILABLE', '当前服务未开启扫码登录');
    return scanManager.cancelScan(req.context.workspaceId, req.params.scanId);
  });

  route(app, 'GET', base + '/login/:sessionId', {
    ...common,
    params: object({ sessionId: uuid }),
  }, async req => loginManager.getSession(req.context.workspaceId, req.params.sessionId));

  route(app, 'POST', base + '/login/:sessionId/cancel', {
    ...common,
    params: object({ sessionId: uuid }),
  }, async req => loginManager.cancelLogin(req.context.workspaceId, req.params.sessionId));

  route(app, 'POST', base + '/:id/verify', {
    ...common,
    params: object({ id: uuid }),
  }, async req => {
    const creds = await readCsShopCredentials(db, vault, req.context.workspaceId, req.params.id);
    if (!creds.count) {
      const shop = await markCsShopStatus(db, req.context.workspaceId, req.params.id, {
        status: 'logged_out',
        lastError: '尚未导入或登录 Cookie',
      });
      return { ok: false, shop, error: '尚未导入或登录 Cookie' };
    }
    try {
      const identity = await verifiers[creds.platform](creds.cookieList);
      if (creds.platformShopId && identity.platformShopId !== creds.platformShopId) {
        throw new Error('Cookie 对应的店铺身份与当前绑定店铺不一致');
      }
      const shop = await upsertCsShop(db, vault, req.context.workspaceId, {
        shopId: req.params.id,
        platform: creds.platform,
        platformShopId: identity.platformShopId,
        shopName: identity.shopName,
        shopLogo: identity.shopLogo ?? '',
        accountName: identity.accountName,
        platformUserId: identity.platformUserId,
        status: 'logged_in',
      });
      return { ok: true, shop, error: '' };
    } catch (err) {
      const message = err instanceof Error ? err.message : '会话校验失败';
      const shop = await markCsShopStatus(db, req.context.workspaceId, req.params.id, {
        status: 'expired',
        lastError: message,
      });
      return { ok: false, shop, error: message };
    }
  });

  route(app, 'PATCH', base + '/:id', {
    ...common,
    params: object({ id: uuid }),
    body: object({ shopName: text(120, 0), aiEnabled: bool, settings: freeObject }, []),
  }, async req => updateCsShopSettings(db, req.context.workspaceId, req.params.id, {
    shopName: req.body.shopName,
    aiEnabled: req.body.aiEnabled,
    settings: req.body.settings,
  }));

  route(app, 'POST', base + '/:id/platform-online', {
    ...common,
    params: object({ id: uuid }),
    body: object({ online: bool }),
  }, async req => {
    const shop = await getCsShop(db, req.context.workspaceId, req.params.id);
    const creds = await readCsShopCredentials(db, vault, req.context.workspaceId, req.params.id);
    if (!creds.count) throw new ApiError(409, 'SHOP_NOT_LOGGED_IN', '该店铺尚未登录');
    if (shop.platform === 'pdd') {
      const client = new PddHttpClient({ shopId: shop.id, userId: shop.platformUserId, cookies: creds.cookiesMap, fetchImpl });
      const monitor = new PddAccountMonitor(client);
      const ok = await monitor.setCsStatus(req.body.online ? 1 : 3);
      if (!ok) throw new ApiError(502, 'PDD_STATUS_FAILED', '拼多多平台上下线切换失败');
    }
    const updated = await updateCsShopSettings(db, req.context.workspaceId, shop.id, {
      settings: { platformOnline: Boolean(req.body.online) },
    });
    return { ok: true, shop: updated };
  });

  route(app, 'POST', base + '/:id/logout', {
    ...common,
    params: object({ id: uuid }),
  }, async req => {
    await csRuntime?.stopShop(req.context.workspaceId, req.params.id);
    return { shop: await logoutCsShop(db, req.context.workspaceId, req.params.id) };
  });

  route(app, 'DELETE', base + '/:id', {
    ...common,
    params: object({ id: uuid }),
  }, async req => {
    await csRuntime?.stopShop(req.context.workspaceId, req.params.id);
    await deleteCsShop(db, req.context.workspaceId, req.params.id);
    return { deleted: true, id: req.params.id };
  });
}
