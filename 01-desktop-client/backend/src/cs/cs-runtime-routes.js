import { ApiError, bool, choice, integer, object, route, text, uuid } from '../http.js';
import { getCsConversation, listCsConversations, listCsMessages, listRiskLogs } from './cs-message-store.js';
import { CS_PLATFORMS } from './cs-shop-store.js';
import { registerQualityRoutes } from './cs-quality.js';
import { rows } from '../db.js';

// A websocket or timer can outlive the HTTP request that started it. Recheck the
// original delegating accounts and route before processing and before delivering.
async function livePermission(app, {workspaceId,accountId}, shopId) {
  const target = await app.workspaceDatabaseRouter.forWorkspace(workspaceId);
  return async () => {
    try {
      if (target !== await app.workspaceDatabaseRouter.forWorkspace(workspaceId)) return false;
      const members = await rows(target,`SELECT m.account_id AS id,m.role,m.state
        FROM cs_shops s
        CROSS JOIN LATERAL (SELECT $3::uuid AS id UNION SELECT (s.knowledge_scope->>'accountId')::uuid
          WHERE s.knowledge_scope IS NOT NULL) a
        LEFT JOIN memberships m ON m.workspace_id=s.workspace_id AND m.account_id=a.id
        WHERE s.workspace_id=$1 AND s.id=$2 AND s.account_role='cs' AND s.status='logged_in'`,
      [workspaceId,shopId,accountId]);
      if (!members.length) return false;
      for (const member of members) {
        if (!member.id || member.state!=='active' || member.role==='member') return false;
        await app.verifyFeature({workspaceId,accountId:member.id,role:member.role},'customer-service');
      }
      return true;
    } catch {
      return false;
    }
  };
}

export function registerCsRuntimeRoutes(app, db, { csRuntime, pddRuntime }) {
  const runtime = csRuntime ?? pddRuntime;
  const common = { manager: true, feature: 'customer-service', tags: ['CS runtime'] };
  registerQualityRoutes(app,db,common);

  route(app, 'GET', '/v1/cs/runtime/status', {
    ...common,
  }, async req => ({
    items: typeof runtime.listStatuses === 'function' ? await runtime.listStatuses(req.context.workspaceId) : [],
  }));

  route(app, 'POST', '/v1/cs/shops/:id/start', {
    ...common,
    params: object({ id: uuid }),
  }, async req => {
    try {
      const authorized = await livePermission(app,req.context,req.params.id);
      if (!await authorized()) throw new Error('无法验证店铺客服授权，请检查店铺状态和授权范围。');
      return await runtime.startShop(req.context.workspaceId, req.params.id, authorized);
    } catch (err) {
      throw new ApiError(409, 'CHANNEL_START_FAILED', err instanceof Error ? err.message : '启动接管通道失败');
    }
  });

  route(app, 'POST', '/v1/cs/shops/:id/stop', {
    ...common,
    params: object({ id: uuid }),
  }, async req => runtime.stopShop(req.context.workspaceId, req.params.id));

  route(app, 'POST', '/v1/cs/shops/:id/sync', {
    ...common,
    params: object({ id: uuid }),
  }, async req => {
    try {
      return await runtime.syncShop(req.context.workspaceId, req.params.id);
    } catch (err) {
      throw new ApiError(409, 'CHANNEL_SYNC_FAILED', err instanceof Error ? err.message : '同步平台会话失败');
    }
  });

  route(app, 'GET', '/v1/cs/shops/:id/status', {
    ...common,
    params: object({ id: uuid }),
  }, async req => runtime.getShopStatus(req.context.workspaceId, req.params.id));

  route(app, 'GET', '/v1/cs/conversations', {
    ...common,
    querystring: object({
      shopId: uuid,
      platform: choice(...CS_PLATFORMS),
      handoffOnly: bool,
      limit: integer(1, 200),
    }, []),
  }, async req => ({
    items: await listCsConversations(db, req.context.workspaceId, req.query),
  }));

  route(app, 'GET', '/v1/cs/conversations/:id/messages', {
    ...common,
    params: object({ id: uuid }),
    querystring: object({ limit: integer(1, 300) }, []),
  }, async req => {
    const conversation = await getCsConversation(db, req.context.workspaceId, req.params.id);
    const items = await listCsMessages(db, req.context.workspaceId, req.params.id, req.query.limit ?? 100);
    return { conversation, items };
  });

  route(app, 'POST', '/v1/cs/conversations/:id/draft', {
    ...common,
    params: object({ id: uuid }),
  }, async req => runtime.draftReply(req.context.workspaceId, req.params.id));

  route(app, 'POST', '/v1/cs/conversations/:id/send', {
    ...common,
    params: object({ id: uuid }),
    body: object({
      content: text(4000, 0),
      kind: choice('text', 'image', 'goods'),
      imageUrl: text(2048, 0),
      goodsId: text(64, 0),
    }, ['content']),
  }, async (req, reply) => {
    const kind = req.body.kind ?? 'text';
    if (kind === 'text' && !req.body.content.trim()) throw new ApiError(400, 'INVALID_INPUT', '发送内容不能为空');
    const result = await runtime.sendManualReply(req.context.workspaceId, req.params.id, req.body);
    reply.code(201);
    return result;
  });

  route(app, 'POST', '/v1/cs/conversations/:id/handoff', {
    ...common,
    params: object({ id: uuid }),
    body: object({ active: bool, reason: text(300, 0) }, ['active']),
  }, async req => ({
    conversation: await runtime.toggleHandoff(req.context.workspaceId, req.params.id, req.body.active, req.body.reason ?? ''),
  }));

  route(app, 'GET', '/v1/cs/risk-logs', {
    ...common,
    querystring: object({ shopId: uuid, limit: integer(1, 300) }, []),
  }, async req => ({
    items: await listRiskLogs(db, req.context.workspaceId, req.query),
  }));
}
