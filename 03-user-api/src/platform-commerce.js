import { row, rows } from './db.js';
import { notFound, object, route, uuid } from './http.js';

const options = { tenant: false, tags: ['Platform operations'] };

async function readDbTotals(db, workspaceId = null) {
  const filter = workspaceId ? 'workspace_id = $1' : '1 = 1';
  const params = workspaceId ? [workspaceId] : [];
  const qOne = sql => row(db, sql, params);

  const [shopRow, convRow, ticketRow, ruleRow, memRow, kbRow, revRow, invRow, enRow, kolRow] = await Promise.all([
    qOne(`SELECT COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE status = 'logged_in')::int AS logged_in,
      COUNT(*) FILTER (WHERE platform = 'pdd')::int AS pdd,
      COUNT(*) FILTER (WHERE platform = 'douyin')::int AS douyin,
      COUNT(*) FILTER (WHERE platform = 'qianniu')::int AS qianniu
      FROM cs_shops WHERE ${filter}`),
    qOne(`SELECT COUNT(*)::int AS sessions,
      COALESCE(SUM(unread_count), 0)::int AS unread,
      COUNT(*) FILTER (WHERE handoff_active)::int AS handoffs
      FROM cs_conversations WHERE ${filter}`),
    qOne(`SELECT COUNT(*) FILTER (WHERE status = 'open')::int AS open_tickets FROM cs_tickets WHERE ${filter}`),
    qOne(`SELECT COUNT(*)::int AS rules FROM cs_rules WHERE ${filter}`),
    qOne(`SELECT COUNT(*)::int AS memories FROM cs_agent_memories WHERE ${filter}`),
    qOne(`SELECT COUNT(*)::int AS kb FROM cs_knowledge WHERE ${filter}`),
    qOne(`SELECT COUNT(*) FILTER (WHERE reply_status = 0)::int AS unreplied,
      COUNT(*) FILTER (WHERE score <= 3 AND NOT is_reported)::int AS bad_pending
      FROM ops_reviews WHERE ${filter}`),
    qOne(`SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending FROM ops_invites WHERE ${filter}`),
    qOne(`SELECT COUNT(*)::int AS enrolls FROM ops_enroll_records WHERE ${filter}`),
    qOne(`SELECT COUNT(*)::int AS kols FROM ops_kol_darens WHERE ${filter}`),
  ]);

  return {
    shopsTotal: shopRow?.total ?? 0,
    loggedInShops: shopRow?.logged_in ?? 0,
    shopsByPlatform: {
      pdd: shopRow?.pdd ?? 0,
      douyin: shopRow?.douyin ?? 0,
      qianniu: shopRow?.qianniu ?? 0,
    },
    sessions: convRow?.sessions ?? 0,
    unread: convRow?.unread ?? 0,
    activeHandoffs: convRow?.handoffs ?? 0,
    openTickets: ticketRow?.open_tickets ?? 0,
    rules: ruleRow?.rules ?? 0,
    memories: memRow?.memories ?? 0,
    knowledgeCount: kbRow?.kb ?? 0,
    unrepliedReviews: revRow?.unreplied ?? 0,
    badPendingReviews: revRow?.bad_pending ?? 0,
    pendingInvites: invRow?.pending ?? 0,
    enrollCount: enRow?.enrolls ?? 0,
    kolCount: kolRow?.kols ?? 0,
  };
}

async function readWorkspaceShops(db, workspaceId) {
  return rows(
    db,
    `SELECT id, platform, account_role AS "accountRole", shop_name AS "shopName",
       platform_shop_id AS "platformShopId", account_name AS "accountName",
       status, ai_enabled AS "aiEnabled", updated_at AS "updatedAt"
     FROM cs_shops WHERE workspace_id = $1 ORDER BY platform, created_at DESC`,
    [workspaceId],
  );
}

export function registerPlatformCommerce(app, { control, router, requireOperator }) {
  route(app, 'GET', '/v1/platform/commerce-summary', {
    ...options,
    summary: 'Aggregate non-secret three-platform shop and AI commerce telemetry across workspaces',
  }, async request => {
    requireOperator(request);
    const routes = await rows(control, 'SELECT workspace_id AS "workspaceId", state FROM workspace_database_routes');
    const dedicatedMap = new Map(routes.map(r => [r.workspaceId, r.state]));
    const totals = await readDbTotals(control);
    let unavailableWorkspaces = 0;

    // Exclude dedicated workspace rows that only exist as empty stubs or stale copies in control,
    // by counting shared workspaces directly via their workspaceIds or resolving dedicated pools.
    if (dedicatedMap.size) {
      const sharedIds = (await rows(control, 'SELECT id FROM workspaces')).map(w => w.id).filter(id => !dedicatedMap.has(id));
      const sharedAgg = {
        shopsTotal: 0, loggedInShops: 0, shopsByPlatform: { pdd: 0, douyin: 0, qianniu: 0 },
        activeHandoffs: 0, openTickets: 0, unrepliedReviews: 0, pendingInvites: 0, enrollCount: 0,
      };
      const addInto = s => {
        sharedAgg.shopsTotal += s.shopsTotal;
        sharedAgg.loggedInShops += s.loggedInShops;
        sharedAgg.shopsByPlatform.pdd += s.shopsByPlatform.pdd;
        sharedAgg.shopsByPlatform.douyin += s.shopsByPlatform.douyin;
        sharedAgg.shopsByPlatform.qianniu += s.shopsByPlatform.qianniu;
        sharedAgg.activeHandoffs += s.activeHandoffs;
        sharedAgg.openTickets += s.openTickets;
        sharedAgg.unrepliedReviews += s.unrepliedReviews;
        sharedAgg.pendingInvites += s.pendingInvites;
        sharedAgg.enrollCount += s.enrollCount;
      };
      for (const id of sharedIds) addInto(await readDbTotals(control, id));
      for (const [wsId, state] of dedicatedMap.entries()) {
        if (state === 'preparing') { unavailableWorkspaces += 1; continue; }
        try {
          const wsDb = await router.forWorkspace(wsId);
          addInto(await readDbTotals(wsDb, wsId));
        } catch {
          unavailableWorkspaces += 1;
        }
      }
      return { ...sharedAgg, unavailableWorkspaces };
    }

    return {
      shopsTotal: totals.shopsTotal,
      loggedInShops: totals.loggedInShops,
      shopsByPlatform: totals.shopsByPlatform,
      activeHandoffs: totals.activeHandoffs,
      openTickets: totals.openTickets,
      unrepliedReviews: totals.unrepliedReviews,
      pendingInvites: totals.pendingInvites,
      enrollCount: totals.enrollCount,
      unavailableWorkspaces,
    };
  });

  route(app, 'GET', '/v1/platform/customers/:workspaceId/commerce', {
    ...options,
    params: object({ workspaceId: uuid }),
    summary: 'Inspect a customer workspace isolated three-platform shops and AI CS/Ops counts',
  }, async request => {
    requireOperator(request);
    const workspaceId = request.params.workspaceId.toLowerCase();
    const ws = await row(control, `SELECT w.id, w.name, w.kind, r.state AS "bindingState"
      FROM workspaces w LEFT JOIN workspace_database_routes r ON r.workspace_id = w.id WHERE w.id = $1`, [workspaceId]);
    if (!ws) throw notFound('Workspace');
    const mode = ws.bindingState ? 'dedicated' : 'shared';
    if (ws.bindingState === 'preparing') {
      return { workspace: { id: ws.id, name: ws.name, kind: ws.kind }, database: { mode, state: 'preparing' }, shops: [], summary: null };
    }
    try {
      const db = await router.forWorkspace(workspaceId);
      const [shops, summary] = await Promise.all([readWorkspaceShops(db, workspaceId), readDbTotals(db, workspaceId)]);
      return { workspace: { id: ws.id, name: ws.name, kind: ws.kind }, database: { mode: db === control ? 'shared' : 'dedicated', state: 'ready' }, shops, summary };
    } catch {
      return { workspace: { id: ws.id, name: ws.name, kind: ws.kind }, database: { mode, state: 'unavailable' }, shops: [], summary: null };
    }
  });
}
