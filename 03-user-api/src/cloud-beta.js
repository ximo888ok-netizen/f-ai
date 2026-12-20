import { randomBytes, randomUUID } from 'node:crypto';
import { catalog } from './catalog.js';
import { consumeCaptcha } from './auth-verification.js';
import { createSession, hashPassword, requireStudioTransport, sessionResponse } from './auth.js';
import { row, rows } from './db.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, route, text, uuid } from './http.js';
import { modelIdSchema, supportedProtocols } from './models.js';
import { modelChatOptions, reasoningFlagPattern, reasoningModes } from './model-chat.js';
import { bindCloudModelProviders, buildModelWithPackages, cloudModelAdapter, cloudModelProviders, refreshCloudModelProviders } from './cloud-model-providers.js';
import { createModelVault } from './runtime-models.js';
import { provisionCredits } from './wallet.js';
import { registerPlatformWalletAdjustments } from './platform-wallet-adjustments.js';
import { sharedShopOperation } from './cs/cs-shop-access.js';

const SUPERADMIN_USERNAME = (process.env.FAI_SUPERADMIN_USER || '10086').trim().toLowerCase();
const SUPERADMIN_PASSWORD = process.env.FAI_SUPERADMIN_PASS;
const SUPERADMIN_EMAIL = 'admin10086@fai-studio.local';

const DEFAULT_BETA_CREDITS = 90000;
const BUILTIN_PLUGIN_SETTINGS_IDS = ['image', 'video', 'copywriting', 'customer-service', 'operations', 'models'];
const DEFAULT_FREE_PLUGINS = new Set(['image', 'video', 'models']);

const ADMIN_ONLY_PREFIXES = [
  '/v1/platform',
  '/v1/merchant',
  '/v1/admin',
  '/v1/agency',
  '/v1/workspace/database',
  '/v1/diagnostics',
  '/v1/settings/model-configs',
];
const ENTERPRISE_ADMIN_PREFIXES = ['/v1/merchant', '/v1/admin/workspace', '/v1/agency', '/v1/workspace/database'];
const inRouteFamily = (path, prefix) => path === prefix || path.startsWith(prefix + '/');
const SHOP_DIRECTORY_FEATURES = ['customer-service', 'operations'];

// Route-prefix -> cloud plugin ID mapping for backend 403 enforcement
const ROUTE_PLUGIN_GATES = [
  { prefix: '/v1/copywriting', pluginId: 'copywriting' },
  { prefix: '/v1/customer-service', pluginId: 'customer-service' },
  { prefix: '/v1/cs/', pluginId: 'customer-service' },
  { prefix: '/v1/ops/', pluginId: 'operations' },
  { prefix: '/v1/operations', pluginId: 'operations' },
  { prefix: '/v1/shop-auth', pluginId: 'operations' },
  { prefix: '/v1/desk-shops', pluginId: 'operations' },
  { prefix: '/v1/shops', pluginId: 'operations' },
  { prefix: '/v1/listing-drafts', pluginId: 'operations' },
  { prefix: '/v1/feishu', pluginId: 'operations' },
  { prefix: '/v1/channels', pluginId: 'operations' },
  { prefix: '/v1/sms', pluginId: 'operations' },
  { prefix: '/v1/harness', pluginId: 'harness' },
  { prefix: '/v1/skill-markets', pluginId: 'harness' },
];

function maskKey(value) {
  if (!value) return '';
  if (value.length <= 8) return '****';
  return value.slice(0, 3) + '****' + value.slice(-4);
}

function generateInviteCode(prefix = 'FAI') {
  const cleanPrefix = String(prefix || 'FAI').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) || 'FAI';
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(8);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) part1 += alphabet[bytes[i] % alphabet.length];
  for (let i = 4; i < 8; i++) part2 += alphabet[bytes[i] % alphabet.length];
  return `${cleanPrefix}-${part1}-${part2}`;
}

function normalizeInviteUsername(raw) {
  const value = typeof raw === 'string' ? raw.normalize('NFKC').trim().toLowerCase() : '';
  if (!/^[\p{L}\p{N}._-]{3,32}$/u.test(value)) {
    throw invalid('用户名须为 3–32 位字符，可使用字母、汉字、数字、点、下划线或连字符');
  }
  if (value === SUPERADMIN_USERNAME || value === 'admin' || value === 'root' || value === 'superadmin') {
    throw new ApiError(409, 'USERNAME_RESERVED', '该用户名为系统保留账号，请更换其他用户名');
  }
  return value;
}

export async function ensureSuperAdmin(db, platformOperatorIds) {
  let account = await row(db, 'SELECT id, username, email, display_name, account_type FROM accounts WHERE username = $1', [SUPERADMIN_USERNAME]);
  if (!account && !SUPERADMIN_PASSWORD) return null;
  if (!account) {
    const id = randomUUID();
    const workspaceId = randomUUID();
    const pwHash = await hashPassword(SUPERADMIN_PASSWORD);
    await db.transaction(async tx => {
      account = await row(tx, `INSERT INTO accounts
        (id, username, phone, email, password_hash, display_name, account_type, email_verified_at, phone_verified_at)
        VALUES ($1, $2, NULL, $3, $4, $5, 'enterprise', now(), now())
        ON CONFLICT (username) DO NOTHING
        RETURNING id, username, email, display_name, account_type`,
      [id, SUPERADMIN_USERNAME, SUPERADMIN_EMAIL, pwHash, '超级管理员 (10086)']);
      if (!account) {
        account = await row(tx, 'SELECT id, username, email, display_name, account_type FROM accounts WHERE username = $1', [SUPERADMIN_USERNAME]);
        return;
      }
      await tx.query('INSERT INTO workspaces (id, kind, name) VALUES ($1, $2, $3)', [workspaceId, 'enterprise', 'F/AI 云端总控空间']);
      await tx.query("INSERT INTO memberships (workspace_id, account_id, role) VALUES ($1, $2, 'owner')", [workspaceId, account.id]);
      await tx.query('INSERT INTO wallets (workspace_id, account_id, balance) VALUES ($1, $2, 99999999)', [workspaceId, account.id]);
      await tx.query(`INSERT INTO account_cloud_policies (account_id, is_beta_personal, allowed_models, note)
        VALUES ($1, false, '["*"]'::jsonb, '系统超级管理员') ON CONFLICT (account_id) DO NOTHING`, [account.id]);
    });
  }
  if (account?.id && platformOperatorIds) {
    platformOperatorIds.add(account.id.toLowerCase());
  }
  return account;
}

export async function getUserUnlockedPlugins(db, accountId, isSuperAdmin) {
  const catalogRows = await rows(db, `SELECT id, name, category, description, icon, tier, default_unlocked AS "defaultUnlocked",
    price_label AS "priceLabel", sort_order AS "sortOrder", active FROM cloud_plugin_catalog ORDER BY sort_order ASC, id ASC`);
  if (isSuperAdmin) {
    return catalogRows.map(p => ({ ...p, unlocked: true, unlockedSource: 'superadmin' }));
  }
  const entRows = await rows(db, 'SELECT plugin_id, unlocked, source FROM account_plugin_entitlements WHERE account_id = $1', [accountId]);
  const byId = new Map(entRows.map(r => [r.plugin_id, r]));
  return catalogRows.map(p => {
    const ent = byId.get(p.id);
    const unlocked = ent ? Boolean(ent.unlocked) : Boolean(p.defaultUnlocked);
    return { ...p, unlocked, unlockedSource: ent ? ent.source : (p.defaultUnlocked ? 'default' : 'locked') };
  });
}

async function isPluginUnlockedForAccount(db, accountId, pluginId, isSuperAdmin) {
  if (isSuperAdmin) return true;
  if (pluginId === 'models') return true;
  const ent = await row(db, 'SELECT unlocked FROM account_plugin_entitlements WHERE account_id = $1 AND plugin_id = $2', [accountId, pluginId]);
  if (ent !== null && ent !== undefined) return Boolean(ent.unlocked);
  const cat = await row(db, 'SELECT default_unlocked FROM cloud_plugin_catalog WHERE id = $1 AND active = true', [pluginId]);
  if (cat) return Boolean(cat.default_unlocked);
  return DEFAULT_FREE_PLUGINS.has(pluginId);
}

async function syncPersonalWorkspacePluginSettings(tx, workspaceId, accountId) {
  const personalOwner = await row(tx, `SELECT 1 FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
    WHERE w.id=$1 AND w.kind='personal' AND m.account_id=$2 AND m.role='owner' AND m.state='active'`, [workspaceId, accountId]);
  if (!personalOwner) return;
  const list = await getUserUnlockedPlugins(tx, accountId, false);
  const byId = new Map(list.map(p => [p.id, p.unlocked]));
  for (const pid of BUILTIN_PLUGIN_SETTINGS_IDS) {
    const unlocked = pid === 'models' ? true : Boolean(byId.get(pid));
    await tx.query(`INSERT INTO plugin_settings (workspace_id, plugin_id, enabled, platform_disabled)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (workspace_id, plugin_id) DO UPDATE SET enabled = excluded.enabled, platform_disabled = excluded.platform_disabled`,
    [workspaceId, pid, unlocked, !unlocked]);
  }
}

export async function registerCloudBeta(app, { db, workspaceDb, providers, platformOperatorIds, stateDir }) {
  // API schema generation has no database. During initial installation the
  // health endpoints must still start, while /ready rejects an unmigrated DB.
  const initialized = db?.query && (await row(db,
    "SELECT to_regclass('accounts') IS NOT NULL AND to_regclass('cloud_model_registry') IS NOT NULL AS ready"))?.ready;
  const superAdmin = initialized ? await ensureSuperAdmin(db, platformOperatorIds) : null;
  const secretHex = process.env.FAI_SHOP_GRANT_KEY || process.env.FAI_MODEL_SECRET_KEY;
  const vault = await createModelVault({ stateDir, secretHex });
  if (initialized) await bindCloudModelProviders(db, providers, vault, platformOperatorIds);

  const isSuperAdmin = account => Boolean(account?.id && platformOperatorIds.has(account.id.toLowerCase()));
  const requireSuperAdmin = request => {
    if (!isSuperAdmin(request.account)) {
      throw new ApiError(403, 'ADMIN_REQUIRED', '仅超级管理员可访问该管理接口');
    }
    return request.account;
  };

  app.decorate('verifyShopDirectory', async request => {
    const { account, context } = request;
    let workspaceDenial;
    for (const pluginId of SHOP_DIRECTORY_FEATURES) {
      if (!await isPluginUnlockedForAccount(db, account.id, pluginId, isSuperAdmin(account))) continue;
      try {
        await app.verifyFeature(context, pluginId);
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || !['PLUGIN_DISABLED', 'FEATURE_NOT_AVAILABLE'].includes(error.code)) throw error;
        workspaceDenial ??= error;
      }
    }
    if (workspaceDenial) throw workspaceDenial;
    throw new ApiError(403, 'PLUGIN_LOCKED', '读取店铺目录需要开通 AI 客服或 AI 运营。');
  });

  // Post-authentication defense-in-depth policy gate invoked immediately after authenticate/authenticateWorkspace
  app.decorate('enforceCloudPolicy', async request => {
    if (!request.account) return;
    if (isSuperAdmin(request.account)) return;

    const urlPath = (request.routeOptions?.url || request.url || '').split('?')[0];

    // Enterprise administration is authorized by its workspace role checks.
    const enterpriseAdminRoute = request.context?.kind === 'enterprise' &&
      ENTERPRISE_ADMIN_PREFIXES.some(prefix => inRouteFamily(urlPath, prefix));
    if (!enterpriseAdminRoute && ADMIN_ONLY_PREFIXES.some(prefix => inRouteFamily(urlPath, prefix))) {
      throw new ApiError(403, 'ADMIN_REQUIRED', '当前账号没有此管理接口的权限');
    }
    // Block self-toggling workspace plugin switches
    if (request.method !== 'GET' && (urlPath === '/v1/plugins' || urlPath.startsWith('/v1/plugins/'))) {
      throw new ApiError(403, 'ADMIN_REQUIRED', '插件开关由云端管理员统一管理');
    }

    // Shared shop handlers apply both account and workspace access in the selected tenant DB.
    if (sharedShopOperation(request) || (['GET', 'HEAD'].includes(request.method) && urlPath === '/v1/desk-shops')) return;

    // 2. Paid plugin route-level enforcement
    for (const gate of ROUTE_PLUGIN_GATES) {
      if (urlPath === gate.prefix || urlPath.startsWith(gate.prefix + '/') || (gate.prefix.endsWith('/') && urlPath.startsWith(gate.prefix))) {
        const ok = await isPluginUnlockedForAccount(db, request.account.id, gate.pluginId, false);
        if (!ok) {
          throw new ApiError(403, 'PLUGIN_LOCKED', `插件「${gate.pluginId}」为付费模块，当前未解锁，请在云端开通后使用`);
        }
        break;
      }
    }

    // 3. Task creation capability & model allowlist enforcement
    if (request.method === 'POST' && urlPath === '/v1/tasks' && request.body) {
      const cap = catalog.get(request.body.capabilityId);
      if (cap && cap.pluginId && cap.pluginId !== 'models') {
        const ok = await isPluginUnlockedForAccount(db, request.account.id, cap.pluginId, false);
        if (!ok) {
          throw new ApiError(403, 'PLUGIN_LOCKED', `模块「${cap.pluginId}」未解锁，请联系管理员或在云端购买开通`);
        }
      }
      if (request.body.modelId) {
        const policy = await row(db, 'SELECT allowed_models FROM account_cloud_policies WHERE account_id = $1', [request.account.id]);
        const allowed = Array.isArray(policy?.allowed_models) ? policy.allowed_models : ['*'];
        if (!allowed.includes('*') && !allowed.includes(request.body.modelId)) {
          throw new ApiError(403, 'MODEL_NOT_ALLOWED', `当前账号未被授权调用模型「${request.body.modelId}」`);
        }
      }
    }
  });

  // ── 1. Public Invite-Code Registration (Unified Web & Client, No SMS/Email) ──
  route(app, 'POST', '/v1/auth/invite-register', {
    auth: false,
    tags: ['Cloud Beta'],
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    summary: 'Register a personal beta account using a cloud invite code (no SMS/email required)',
    body: object({
      username: text(64, 3),
      password: text(128, 6),
      inviteCode: text(64, 4),
      displayName: text(100, 1),
      captchaId: uuid,
      captchaAnswer: text(16, 1),
    }, ['username', 'password', 'inviteCode', 'captchaId', 'captchaAnswer']),
  }, async (request, reply) => {
    if (request.headers['x-fai-studio-session']) requireStudioTransport(request);
    const { password, captchaId, captchaAnswer } = request.body;
    await consumeCaptcha(db, captchaId, captchaAnswer);

    const username = normalizeInviteUsername(request.body.username);
    const displayName = (request.body.displayName || username).trim() || username;
    const code = request.body.inviteCode.trim().toUpperCase();

    const result = await db.transaction(async tx => {
      // Lock invite code row FOR UPDATE to prevent race-condition double redemption
      const invite = await row(tx, 'SELECT * FROM beta_invite_codes WHERE code = $1 FOR UPDATE', [code]);
      if (!invite || invite.revoked) {
        throw new ApiError(400, 'INVITE_CODE_INVALID', '邀请码无效或已作废，请联系管理员获取内测邀请码');
      }
      if (invite.used_count >= invite.max_uses) {
        throw new ApiError(409, 'INVITE_CODE_EXHAUSTED', '该邀请码已达到使用次数上限');
      }
      const existingUser = await row(tx, 'SELECT id FROM accounts WHERE username = $1', [username]);
      if (existingUser) {
        throw new ApiError(409, 'USERNAME_IN_USE', '该用户名已被注册，请直接登录或更换用户名');
      }

      const consumed = await row(tx, `UPDATE beta_invite_codes SET used_count = used_count + 1
        WHERE code = $1 AND NOT revoked AND used_count < max_uses RETURNING *`, [code]);
      if (!consumed) {
        throw new ApiError(409, 'INVITE_CODE_EXHAUSTED', '该邀请码已被抢注用尽');
      }

      const accountId = randomUUID();
      const workspaceId = randomUUID();
      const internalEmail = `u_${accountId.slice(0, 12)}@personal.fai.local`;
      const pwHash = await hashPassword(password);

      const account = await row(tx, `INSERT INTO accounts
        (id, username, phone, email, password_hash, display_name, account_type, email_verified_at, phone_verified_at)
        VALUES ($1, $2, NULL, $3, $4, $5, 'personal', now(), now())
        RETURNING id, username, email, display_name, account_type`,
      [accountId, username, internalEmail, pwHash, displayName]);

      await tx.query('INSERT INTO workspaces (id, kind, name) VALUES ($1, $2, $3)', [workspaceId, 'personal', `${displayName} 的工作台`]);
      await tx.query("INSERT INTO memberships (workspace_id, account_id, role) VALUES ($1, $2, 'owner')", [workspaceId, account.id]);
      await tx.query('INSERT INTO wallets (workspace_id, account_id, balance) VALUES ($1, $2, 0)', [workspaceId, account.id]);

      const creditsToGrant = Number.isInteger(invite.credits) ? invite.credits : DEFAULT_BETA_CREDITS;
      if (creditsToGrant > 0) {
        await tx.query('UPDATE wallets SET balance = balance + $3 WHERE workspace_id = $1 AND account_id = $2', [workspaceId, account.id, creditsToGrant]);
        await tx.query("INSERT INTO ledger (workspace_id, account_id, reference, operation, amount) VALUES ($1, $2, $3, 'credit', $4)",
          [workspaceId, account.id, 'beta-invite:' + code, creditsToGrant]);
      }

      await tx.query(`INSERT INTO beta_invite_redemptions (id, code, account_id, workspace_id, credits_granted)
        VALUES ($1, $2, $3, $4, $5)`, [randomUUID(), code, account.id, workspaceId, creditsToGrant]);

      const allowedModels = Array.isArray(invite.allowed_models) && invite.allowed_models.length ? invite.allowed_models : ['*'];
      await tx.query(`INSERT INTO account_cloud_policies (account_id, is_beta_personal, allowed_models, invite_code, note)
        VALUES ($1, true, $2::jsonb, $3, $4)`, [account.id, JSON.stringify(allowedModels), code, invite.note || '']);

      const invitePlugins = Array.isArray(invite.unlocked_plugins) && invite.unlocked_plugins.length
        ? invite.unlocked_plugins : ['image', 'video'];
      const catalogPlugins = await rows(tx, 'SELECT id, default_unlocked FROM cloud_plugin_catalog WHERE active = true');
      for (const cp of catalogPlugins) {
        const shouldUnlock = cp.default_unlocked || invitePlugins.includes(cp.id);
        await tx.query(`INSERT INTO account_plugin_entitlements (account_id, plugin_id, unlocked, source)
          VALUES ($1, $2, $3, $4) ON CONFLICT (account_id, plugin_id) DO UPDATE SET unlocked = excluded.unlocked`,
        [account.id, cp.id, shouldUnlock, shouldUnlock ? 'invite' : 'locked']);
      }

      await syncPersonalWorkspacePluginSettings(tx, workspaceId, account.id);
      const session = await createSession(tx, account);
      const plugins = await getUserUnlockedPlugins(tx, account.id, false);
      return {
        ...session,
        isSuperAdmin: false,
        credits: creditsToGrant,
        unlockedPlugins: plugins.filter(p => p.unlocked).map(p => p.id),
      };
    });

    return reply.code(201).send(sessionResponse(request, reply, result));
  });

  // ── 2. Authenticated Invite Code Redemption (for existing personal users) ──
  route(app, 'POST', '/v1/auth/invite-redeem', {
    tenant: false,
    tags: ['Cloud Beta'],
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    summary: 'Redeem an additional invite code to receive credits or plugin unlocks',
    body: object({ inviteCode: text(64, 4) }),
  }, async request => {
    const code = request.body.inviteCode.trim().toUpperCase();
    const accountId = request.account.id;
    return db.transaction(async tx => {
      const invite = await row(tx, 'SELECT * FROM beta_invite_codes WHERE code = $1 FOR UPDATE', [code]);
      if (!invite || invite.revoked) throw new ApiError(400, 'INVITE_CODE_INVALID', '邀请码无效或已作废');
      if (invite.used_count >= invite.max_uses) throw new ApiError(409, 'INVITE_CODE_EXHAUSTED', '该邀请码已用尽');
      const dup = await row(tx, 'SELECT 1 FROM beta_invite_redemptions WHERE code = $1 AND account_id = $2', [code, accountId]);
      if (dup) throw new ApiError(409, 'INVITE_ALREADY_REDEEMED', '您已核销过该邀请码');

      const ws = await row(tx, "SELECT workspace_id FROM memberships WHERE account_id = $1 AND state = 'active' ORDER BY created_at LIMIT 1", [accountId]);
      if (!ws) throw notFound('Workspace');

      const consumed = await row(tx, `UPDATE beta_invite_codes SET used_count = used_count + 1
        WHERE code = $1 AND NOT revoked AND used_count < max_uses RETURNING *`, [code]);
      if (!consumed) throw new ApiError(409, 'INVITE_CODE_EXHAUSTED', '该邀请码已用尽');

      const creditsToGrant = Number.isInteger(invite.credits) ? invite.credits : DEFAULT_BETA_CREDITS;
      if (creditsToGrant > 0) {
        await tx.query('UPDATE wallets SET balance = balance + $3 WHERE workspace_id = $1 AND account_id = $2', [ws.workspace_id, accountId, creditsToGrant]);
        await tx.query("INSERT INTO ledger (workspace_id, account_id, reference, operation, amount) VALUES ($1, $2, $3, 'credit', $4)",
          [ws.workspace_id, accountId, 'beta-invite-redeem:' + code, creditsToGrant]);
      }
      await tx.query(`INSERT INTO beta_invite_redemptions (id, code, account_id, workspace_id, credits_granted)
        VALUES ($1, $2, $3, $4, $5)`, [randomUUID(), code, accountId, ws.workspace_id, creditsToGrant]);

      const invitePlugins = Array.isArray(invite.unlocked_plugins) ? invite.unlocked_plugins : [];
      for (const pid of invitePlugins) {
        const exists = await row(tx, 'SELECT 1 FROM cloud_plugin_catalog WHERE id = $1', [pid]);
        if (exists) {
          await tx.query(`INSERT INTO account_plugin_entitlements (account_id, plugin_id, unlocked, source)
            VALUES ($1, $2, true, 'invite') ON CONFLICT (account_id, plugin_id) DO UPDATE SET unlocked = true, source = 'invite', updated_at = now()`,
          [accountId, pid]);
        }
      }
      await syncPersonalWorkspacePluginSettings(tx, ws.workspace_id, accountId);
      const wallet = await row(tx, 'SELECT balance, reserved, balance - reserved AS available FROM wallets WHERE workspace_id = $1 AND account_id = $2', [ws.workspace_id, accountId]);
      return { ok: true, code, creditsGranted: creditsToGrant, wallet };
    });
  });

  // ── 3. Client Cloud Plugin Catalog & Live Entitlement Sync ──
  route(app, 'GET', '/v1/plugins/catalog', {
    tenant: false,
    tags: ['Cloud Plugins'],
    summary: 'Sync cloud plugin catalog, live lock status, wallet credits, and allowed models',
  }, async request => {
    const admin = isSuperAdmin(request.account);
    const plugins = await getUserUnlockedPlugins(db, request.account.id, admin);
    const ws = await row(db, "SELECT w.workspace_id, w.balance, w.reserved, w.balance - w.reserved AS available FROM wallets w JOIN memberships m USING(workspace_id, account_id) WHERE w.account_id = $1 AND m.state = 'active' ORDER BY m.created_at LIMIT 1", [request.account.id]);
    const policy = await row(db, 'SELECT allowed_models, invite_code FROM account_cloud_policies WHERE account_id = $1', [request.account.id]);
    const allowedModels = admin ? ['*'] : (Array.isArray(policy?.allowed_models) ? policy.allowed_models : ['*']);
    const cloudModels = [...(await cloudModelProviders(db, providers)).values()]
      .filter(adapter => adapter.cloudRegistry && (allowedModels.includes('*') || allowedModels.includes(adapter.info.id)))
      .map(({ info, cloudLabel, cloudCreditCost, cloudPriority, cloudTier }) => ({
        id: info.id,
        label: cloudLabel,
        kind: info.kind,
        protocol: admin ? info.protocol : info.kind,
        model: admin ? info.model : cloudLabel,
        creditCost: Number.isInteger(cloudCreditCost) ? cloudCreditCost : null,
        priority: Number.isInteger(cloudPriority) ? cloudPriority : 100,
        tier: cloudTier || 'standard',
      }))
      .sort((left, right) => (left.priority - right.priority) || left.id.localeCompare(right.id));

    return {
      isSuperAdmin: admin,
      account: {
        id: request.account.id,
        displayName: request.account.displayName,
        type: request.account.type,
      },
      wallet: ws ? { workspaceId: ws.workspace_id, balance: ws.balance, reserved: ws.reserved, available: ws.available } : null,
      allowedModels,
      cloudModels,
      plugins: plugins.filter(p => p.active),
    };
  });

  // ── 4. Superadmin Cloud Management APIs (10086 ONLY) ──
  const adminOpts = { tenant: false, tags: ['Cloud Superadmin'] };

  route(app, 'GET', '/v1/platform/cloud-overview', { ...adminOpts, summary: 'Cloud control center overview stats' }, async request => {
    requireSuperAdmin(request);
    const [stats, recentUsers, recentRedemptions] = await Promise.all([
      row(db, `SELECT
        (SELECT count(*)::int FROM accounts) AS "totalUsers",
        (SELECT count(*)::int FROM accounts WHERE account_type = 'personal') AS "personalUsers",
        (SELECT count(*)::int FROM beta_invite_codes) AS "totalInvites",
        (SELECT count(*)::int FROM beta_invite_codes WHERE NOT revoked AND used_count < max_uses) AS "availableInvites",
        (SELECT count(*)::int FROM beta_invite_redemptions) AS "totalRedemptions",
        (SELECT COALESCE(sum(credits_granted), 0)::bigint::text FROM beta_invite_redemptions) AS "totalInviteCredits",
        (SELECT count(*)::int FROM cloud_plugin_catalog WHERE active = true) AS "activePlugins",
        (SELECT count(*)::int FROM cloud_model_registry WHERE enabled = true) AS "activeCloudModels",
        (SELECT count(*)::int FROM knowledge_bases) AS "totalKnowledgeBases",
        (SELECT count(*)::int FROM documents) AS "totalDocuments"`),
      rows(db, `SELECT a.id, a.username, a.display_name AS "displayName", a.account_type AS type, a.created_at AS "createdAt",
        w.balance, p.invite_code AS "inviteCode"
        FROM accounts a
        LEFT JOIN memberships m ON m.account_id = a.id
        LEFT JOIN wallets w ON w.workspace_id = m.workspace_id AND w.account_id = a.id
        LEFT JOIN account_cloud_policies p ON p.account_id = a.id
        ORDER BY a.created_at DESC LIMIT 10`),
      rows(db, `SELECT r.code, r.credits_granted AS "creditsGranted", r.redeemed_at AS "redeemedAt",
        a.username, a.display_name AS "displayName"
        FROM beta_invite_redemptions r JOIN accounts a ON a.id = r.account_id
        ORDER BY r.redeemed_at DESC LIMIT 10`),
    ]);
    return { superAdminId: superAdmin?.id ?? request.account.id, stats, recentUsers, recentRedemptions };
  });

  route(app, 'GET', '/v1/platform/invite-codes', { ...adminOpts, summary: 'List all beta invite codes' }, async request => {
    requireSuperAdmin(request);
    const items = await rows(db, `SELECT c.code, c.credits, c.max_uses AS "maxUses", c.used_count AS "usedCount",
      c.allowed_models AS "allowedModels", c.unlocked_plugins AS "unlockedPlugins",
      c.note, c.revoked, c.created_at AS "createdAt",
      COALESCE(json_agg(json_build_object('username', a.username, 'displayName', a.display_name, 'redeemedAt', r.redeemed_at))
        FILTER (WHERE r.id IS NOT NULL), '[]'::json) AS redemptions
      FROM beta_invite_codes c
      LEFT JOIN beta_invite_redemptions r ON r.code = c.code
      LEFT JOIN accounts a ON a.id = r.account_id
      GROUP BY c.code
      ORDER BY c.created_at DESC LIMIT 200`);
    return { items };
  });

  route(app, 'POST', '/v1/platform/invite-codes', {
    ...adminOpts,
    summary: 'Generate one or more beta invite codes (default 90,000 credits)',
    body: object({
      count: integer(1, 50),
      credits: integer(0, 100000000),
      maxUses: integer(1, 10000),
      prefix: text(16, 1),
      customCode: text(40, 4),
      allowedModels: array(text(64, 1), 50),
      unlockedPlugins: array(text(64, 1), 50),
      note: text(200, 0),
    }, []),
  }, async (request, reply) => {
    const admin = requireSuperAdmin(request);
    const count = request.body.customCode ? 1 : (request.body.count ?? 1);
    const credits = request.body.credits ?? DEFAULT_BETA_CREDITS;
    const maxUses = request.body.maxUses ?? 1;
    const prefix = request.body.prefix || 'FAI';
    const allowedModels = request.body.allowedModels?.length ? request.body.allowedModels : ['*'];
    const unlockedPlugins = request.body.unlockedPlugins?.length ? request.body.unlockedPlugins : ['image', 'video'];
    const note = (request.body.note || '').trim();

    const created = [];
    await db.transaction(async tx => {
      for (let i = 0; i < count; i++) {
        const code = request.body.customCode
          ? request.body.customCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '')
          : generateInviteCode(prefix);
        if (code.length < 4) throw invalid('自定义邀请码至少需要 4 位字母或数字');
        const saved = await row(tx, `INSERT INTO beta_invite_codes
          (code, credits, max_uses, allowed_models, unlocked_plugins, note, created_by)
          VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
          ON CONFLICT (code) DO NOTHING
          RETURNING code, credits, max_uses AS "maxUses", used_count AS "usedCount", allowed_models AS "allowedModels", unlocked_plugins AS "unlockedPlugins", note, revoked, created_at AS "createdAt"`,
        [code, credits, maxUses, JSON.stringify(allowedModels), JSON.stringify(unlockedPlugins), note, admin.id]);
        if (!saved) throw new ApiError(409, 'INVITE_CODE_EXISTS', `邀请码 ${code} 已存在`);
        created.push(saved);
      }
    });
    return reply.code(201).send({ items: created });
  });

  route(app, 'DELETE', '/v1/platform/invite-codes/:code', {
    ...adminOpts,
    summary: 'Revoke a beta invite code',
    params: object({ code: text(64, 1) }),
  }, async request => {
    requireSuperAdmin(request);
    const code = request.params.code.trim().toUpperCase();
    const updated = await row(db, 'UPDATE beta_invite_codes SET revoked = true WHERE code = $1 RETURNING code, revoked', [code]);
    if (!updated) throw notFound('Invite code');
    return updated;
  });

  route(app, 'GET', '/v1/platform/users', { ...adminOpts, summary: 'List all users with credits, plugins, and allowed models' }, async request => {
    requireSuperAdmin(request);
    const users = await rows(db, `SELECT a.id, a.username, a.email, a.display_name AS "displayName",
      a.account_type AS type, a.created_at AS "createdAt",
      m.workspaces AS "creditWorkspaces",
      CASE WHEN jsonb_array_length(m.workspaces)=1 THEN m.workspaces->0->>'id' END AS "workspaceId",
      CASE WHEN jsonb_array_length(m.workspaces)=1 THEN m.workspaces->0->>'role' END AS "workspaceRole",
      w.balance, w.reserved, w.balance - w.reserved AS available,
      COALESCE(p.allowed_models, '["*"]'::jsonb) AS "allowedModels",
      p.invite_code AS "inviteCode", COALESCE(p.note, '') AS note
      FROM accounts a
      LEFT JOIN LATERAL (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', ws.id, 'name', ws.name, 'role', m.role)
          ORDER BY lower(ws.name),ws.id), '[]'::jsonb) AS workspaces
        FROM memberships m JOIN workspaces ws ON ws.id=m.workspace_id WHERE m.account_id=a.id AND m.state='active'
      ) m ON true
      LEFT JOIN wallets w ON jsonb_array_length(m.workspaces)=1
        AND w.workspace_id=(m.workspaces->0->>'id')::uuid AND w.account_id=a.id
      LEFT JOIN account_cloud_policies p ON p.account_id = a.id
      ORDER BY a.created_at DESC LIMIT 200`);

    const allEnts = await rows(db, 'SELECT account_id, plugin_id, unlocked FROM account_plugin_entitlements');
    const catalogPlugins = await rows(db, 'SELECT id, default_unlocked FROM cloud_plugin_catalog WHERE active = true ORDER BY sort_order, id');
    const entByUser = new Map();
    for (const e of allEnts) {
      if (!entByUser.has(e.account_id)) entByUser.set(e.account_id, new Map());
      entByUser.get(e.account_id).set(e.plugin_id, e.unlocked);
    }

    const items = users.map(u => {
      const admin = platformOperatorIds.has(u.id.toLowerCase());
      const uMap = entByUser.get(u.id) || new Map();
      const unlockedPlugins = admin
        ? catalogPlugins.map(c => c.id)
        : catalogPlugins.filter(c => uMap.has(c.id) ? uMap.get(c.id) : c.default_unlocked).map(c => c.id);
      return { ...u, isSuperAdmin: admin, unlockedPlugins };
    });
    return { items };
  });

  registerPlatformWalletAdjustments(app, db, requireSuperAdmin);

  route(app, 'PUT', '/v1/platform/users/:accountId/plugins', {
    ...adminOpts,
    summary: 'Unlock or lock a cloud plugin for a specific user (instant sync)',
    params: object({ accountId: uuid }),
    body: object({ pluginId: text(64, 1), unlocked: bool }),
  }, async request => {
    const admin = requireSuperAdmin(request);
    const { accountId } = request.params;
    const { pluginId, unlocked } = request.body;
    return db.transaction(async tx => {
      const user = await row(tx, 'SELECT id FROM accounts WHERE id = $1', [accountId]);
      if (!user) throw notFound('Account');
      const plugin = await row(tx, 'SELECT id FROM cloud_plugin_catalog WHERE id = $1', [pluginId]);
      if (!plugin) throw notFound('Plugin');
      await tx.query(`INSERT INTO account_plugin_entitlements (account_id, plugin_id, unlocked, source, granted_by, updated_at)
        VALUES ($1, $2, $3, 'admin', $4, now())
        ON CONFLICT (account_id, plugin_id) DO UPDATE SET unlocked = excluded.unlocked, source = 'admin', granted_by = excluded.granted_by, updated_at = now()`,
      [accountId, pluginId, unlocked, admin.id]);
      const ws = await row(tx, 'SELECT workspace_id FROM memberships WHERE account_id = $1 ORDER BY created_at LIMIT 1', [accountId]);
      if (ws) await syncPersonalWorkspacePluginSettings(tx, ws.workspace_id, accountId);
      const plugins = await getUserUnlockedPlugins(tx, accountId, platformOperatorIds.has(accountId.toLowerCase()));
      return { accountId, pluginId, unlocked, unlockedPlugins: plugins.filter(p => p.unlocked).map(p => p.id) };
    });
  });

  route(app, 'PUT', '/v1/platform/users/:accountId/models', {
    ...adminOpts,
    summary: 'Assign allowed cloud models for a specific user',
    params: object({ accountId: uuid }),
    body: object({ allowedModels: array(text(64, 1), 100) }),
  }, async request => {
    requireSuperAdmin(request);
    const { accountId } = request.params;
    const allowedModels = request.body.allowedModels.length ? request.body.allowedModels : ['*'];
    const user = await row(db, 'SELECT id FROM accounts WHERE id = $1', [accountId]);
    if (!user) throw notFound('Account');
    await db.query(`INSERT INTO account_cloud_policies (account_id, allowed_models, updated_at)
      VALUES ($1, $2::jsonb, now())
      ON CONFLICT (account_id) DO UPDATE SET allowed_models = excluded.allowed_models, updated_at = now()`,
    [accountId, JSON.stringify(allowedModels)]);
    return { accountId, allowedModels };
  });

  // ── 5. Superadmin "Everything is a Plugin" Cloud Registry Management ──
  route(app, 'GET', '/v1/platform/plugins', { ...adminOpts, summary: 'List all cloud plugins in registry' }, async request => {
    requireSuperAdmin(request);
    const items = await rows(db, `SELECT id, name, category, description, icon, tier, default_unlocked AS "defaultUnlocked",
      price_label AS "priceLabel", sort_order AS "sortOrder", active, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM cloud_plugin_catalog ORDER BY sort_order ASC, id ASC`);
    return { items };
  });

  route(app, 'POST', '/v1/platform/plugins', {
    ...adminOpts,
    summary: 'Register a new cloud plugin (automatically syncs to all personal clients as greyed paid-locked)',
    body: object({
      id: { ...text(48, 2), pattern: '^[a-z][a-z0-9_-]{1,47}$' },
      name: text(60, 1),
      category: text(40, 1),
      description: text(300, 0),
      icon: text(32, 1),
      tier: choice('free', 'paid'),
      defaultUnlocked: bool,
      priceLabel: text(60, 0),
      sortOrder: integer(0, 9999),
    }, ['id', 'name']),
  }, async (request, reply) => {
    requireSuperAdmin(request);
    const {
      id, name, category = 'module', description = '', icon = 'spark',
      tier = 'paid', defaultUnlocked = false, priceLabel = '付费解锁', sortOrder = 100,
    } = request.body;
    const saved = await row(db, `INSERT INTO cloud_plugin_catalog
      (id, name, category, description, icon, tier, default_unlocked, price_label, sort_order, active)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)
      ON CONFLICT (id) DO NOTHING
      RETURNING id, name, category, description, icon, tier, default_unlocked AS "defaultUnlocked", price_label AS "priceLabel", sort_order AS "sortOrder", active`,
    [id, name.trim(), category, description.trim(), icon, tier, Boolean(defaultUnlocked), priceLabel.trim() || '付费解锁', sortOrder]);
    if (!saved) throw new ApiError(409, 'PLUGIN_EXISTS', `插件 ID「${id}」已存在`);
    return reply.code(201).send(saved);
  });

  route(app, 'PUT', '/v1/platform/plugins/:id', {
    ...adminOpts,
    summary: 'Update a cloud plugin definition',
    params: object({ id: text(64, 1) }),
    body: object({
      name: text(60, 1),
      category: text(40, 1),
      description: text(300, 0),
      tier: choice('free', 'paid'),
      defaultUnlocked: bool,
      priceLabel: text(60, 0),
      sortOrder: integer(0, 9999),
      active: bool,
    }, []),
  }, async request => {
    requireSuperAdmin(request);
    const { id } = request.params;
    const b = request.body;
    const updated = await row(db, `UPDATE cloud_plugin_catalog SET
      name = COALESCE($2, name),
      category = COALESCE($3, category),
      description = COALESCE($4, description),
      tier = COALESCE($5, tier),
      default_unlocked = COALESCE($6, default_unlocked),
      price_label = COALESCE($7, price_label),
      sort_order = COALESCE($8, sort_order),
      active = COALESCE($9, active),
      updated_at = now()
      WHERE id = $1
      RETURNING id, name, category, description, icon, tier, default_unlocked AS "defaultUnlocked", price_label AS "priceLabel", sort_order AS "sortOrder", active`,
    [id, b.name ?? null, b.category ?? null, b.description ?? null, b.tier ?? null, b.defaultUnlocked ?? null, b.priceLabel ?? null, b.sortOrder ?? null, b.active ?? null]);
    if (!updated) throw notFound('Plugin');
    return updated;
  });

  route(app, 'DELETE', '/v1/platform/plugins/:id', {
    ...adminOpts,
    summary: 'Delete a custom cloud plugin',
    params: object({ id: text(64, 1) }),
  }, async request => {
    requireSuperAdmin(request);
    const { id } = request.params;
    if (['image', 'video'].includes(id)) throw invalid('内置核心插件 image / video 不可删除');
    const deleted = await row(db, 'DELETE FROM cloud_plugin_catalog WHERE id = $1 RETURNING id', [id]);
    if (!deleted) throw notFound('Plugin');
    return { deleted: deleted.id };
  });

  const defaultCostByKind = kind => {
    const capId = kind === 'image' ? 'image.main-image' : kind === 'video' ? 'video.compose' : 'model.chat';
    return catalog.get(capId)?.cost ?? 1;
  };
  const presentCloudModel = (m, pkgMap = new Map()) => {
    const kind = supportedProtocols[m.protocol] || 'text';
    const packageIds = Array.isArray(m.package_ids ?? m.packageIds) ? (m.package_ids ?? m.packageIds).filter(Boolean) : [];
    const boundPackages = packageIds
      .map(pid => pkgMap.get(pid))
      .filter(Boolean)
      .sort((a, b) => (a.priority - b.priority) || a.id.localeCompare(b.id))
      .map(p => ({ id: p.id, name: p.name, priority: p.priority, enabled: Boolean(p.enabled) }));
    return {
      id: m.id,
      label: m.label,
      kind,
      protocol: m.protocol,
      model: m.model,
      baseUrl: m.base_url ?? m.baseUrl ?? '',
      hasKey: Boolean(m.hasKey ?? (m.api_key_cipher && m.api_key_cipher !== '')),
      keyHint: m.key_hint ?? m.keyHint ?? '',
      streamText: Boolean(m.stream_text ?? m.streamText),
      vision: Boolean(m.vision),
      reasoning: m.reasoning || 'off',
      reasoningFlag: m.reasoning_flag ?? m.reasoningFlag ?? null,
      creditCost: Number.isInteger(m.credit_cost ?? m.creditCost) ? (m.credit_cost ?? m.creditCost) : null,
      defaultCost: defaultCostByKind(kind),
      priority: Number.isInteger(m.priority) ? m.priority : 100,
      tier: m.tier || 'standard',
      vendorNote: m.vendor_note ?? m.vendorNote ?? '',
      packageIds,
      boundPackages,
      enabled: Boolean(m.enabled),
      updatedAt: m.updated_at ?? m.updatedAt,
    };
  };

  const presentPackage = p => ({
    id: p.id,
    name: p.name,
    baseUrl: p.base_url ?? p.baseUrl,
    hasKey: Boolean(p.hasKey ?? (p.api_key_cipher && p.api_key_cipher !== '')),
    keyHint: p.key_hint ?? p.keyHint ?? '',
    priority: Number.isInteger(p.priority) ? p.priority : 10,
    enabled: Boolean(p.enabled),
    note: p.note ?? '',
    updatedAt: p.updated_at ?? p.updatedAt,
  });

  // ── 5.5 Superadmin API Package Pool (Packages A / B / C / D for Same-Model Failover) ──
  route(app, 'GET', '/v1/platform/api-packages', { ...adminOpts, summary: 'List API vendor packages (A/B/C/D) with masked keys' }, async request => {
    requireSuperAdmin(request);
    const items = await rows(db, `SELECT id, name, base_url,
      (api_key_cipher IS NOT NULL AND api_key_cipher <> '') AS "hasKey", key_hint,
      priority, enabled, note, updated_at
      FROM cloud_api_packages ORDER BY priority ASC, updated_at ASC, id ASC`);
    return { items: items.map(presentPackage) };
  });

  route(app, 'POST', '/v1/platform/api-packages', {
    ...adminOpts,
    summary: 'Create or update an API vendor package (API key encrypted via AES-256-GCM)',
    body: object({
      id: { ...text(48, 2), pattern: '^[a-z0-9][a-z0-9_-]{1,47}$' },
      name: text(80, 1),
      baseUrl: text(500, 8),
      apiKey: text(500, 0),
      priority: integer(1, 9999),
      enabled: bool,
      note: text(200, 0),
    }, ['id', 'name', 'baseUrl']),
  }, async (request, reply) => {
    requireSuperAdmin(request);
    const b = request.body;
    const saved = await db.transaction(async tx => {
      const existing = await row(tx, 'SELECT api_key_cipher, key_hint, priority, enabled, note FROM cloud_api_packages WHERE id = $1', [b.id]);
      const rawKey = (b.apiKey || '').trim();
      if ((rawKey || existing?.api_key_cipher) && !secretHex && !stateDir) {
        throw new ApiError(503, 'MODEL_VAULT_NOT_CONFIGURED', '请先为服务配置持久的模型密钥保管库。');
      }
      const apiKeyCipher = rawKey ? vault.seal('cloud-package/' + b.id, rawKey) : (existing?.api_key_cipher ?? null);
      const keyHint = rawKey ? maskKey(rawKey) : (existing?.key_hint ?? '');
      const baseUrl = b.baseUrl.trim();
      const parsed = URL.parse(baseUrl);
      if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
        throw invalid('请输入有效的 http:// 或 https:// 接口 Base URL');
      }
      return row(tx, `INSERT INTO cloud_api_packages
        (id, name, base_url, api_key_cipher, key_hint, priority, enabled, note, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
        ON CONFLICT (id) DO UPDATE SET
          name = excluded.name, base_url = excluded.base_url,
          api_key_cipher = excluded.api_key_cipher, key_hint = excluded.key_hint,
          priority = excluded.priority, enabled = excluded.enabled, note = excluded.note, updated_at = now()
        RETURNING *`,
      [b.id, b.name.trim(), baseUrl, apiKeyCipher, keyHint,
        b.priority ?? existing?.priority ?? 10, b.enabled ?? existing?.enabled ?? true,
        b.note !== undefined ? b.note.trim() : (existing?.note ?? '')]);
    });
    await refreshCloudModelProviders(db, providers);
    return reply.code(201).send(presentPackage(saved));
  });

  route(app, 'PATCH', '/v1/platform/api-packages/:id', {
    ...adminOpts,
    summary: 'Quickly toggle, rename or reprioritize an API vendor package',
    params: object({ id: text(64, 1) }),
    body: object({
      name: text(80, 1),
      priority: integer(1, 9999),
      enabled: bool,
      note: text(200, 0),
    }, []),
  }, async request => {
    requireSuperAdmin(request);
    const { id } = request.params;
    const b = request.body;
    const saved = await row(db, `UPDATE cloud_api_packages SET
      name = COALESCE($2, name),
      priority = COALESCE($3, priority),
      enabled = COALESCE($4, enabled),
      note = COALESCE($5, note),
      updated_at = now()
      WHERE id = $1 RETURNING *`,
    [id, b.name !== undefined ? b.name.trim() : null, b.priority ?? null, b.enabled ?? null, b.note !== undefined ? b.note.trim() : null]);
    if (!saved) throw notFound('API package');
    await refreshCloudModelProviders(db, providers);
    return presentPackage(saved);
  });

  route(app, 'DELETE', '/v1/platform/api-packages/:id', {
    ...adminOpts,
    summary: 'Delete an API vendor package and unbind it from models',
    params: object({ id: text(64, 1) }),
  }, async request => {
    requireSuperAdmin(request);
    const { id } = request.params;
    const deleted = await db.transaction(async tx => {
      const removed = await row(tx, 'DELETE FROM cloud_api_packages WHERE id = $1 RETURNING id', [id]);
      if (!removed) return null;
      await tx.query(`UPDATE cloud_model_registry
        SET package_ids = COALESCE((SELECT jsonb_agg(elem) FROM jsonb_array_elements_text(package_ids) AS elem WHERE elem <> $1), '[]'::jsonb)
        WHERE package_ids ? $1`, [id]);
      return removed;
    });
    if (!deleted) throw notFound('API package');
    await refreshCloudModelProviders(db, providers);
    return { deleted: id };
  });

  // ── 6. Superadmin Cloud Model Key Vault Management (Keys Encrypted & Never Leaked) ──
  route(app, 'GET', '/v1/platform/cloud-models', { ...adminOpts, summary: 'List cloud AI models with package bindings & per-model credit pricing' }, async request => {
    requireSuperAdmin(request);
    const [records, pkgRows] = await Promise.all([
      rows(db, `SELECT id, label, protocol, model, base_url,
        (api_key_cipher IS NOT NULL AND api_key_cipher <> '') AS "hasKey", key_hint,
        stream_text, vision, reasoning, reasoning_flag, credit_cost, priority, tier, vendor_note, package_ids, enabled, updated_at
        FROM cloud_model_registry ORDER BY priority ASC, updated_at DESC, id ASC`),
      rows(db, 'SELECT id, name, priority, enabled FROM cloud_api_packages ORDER BY priority ASC, id ASC'),
    ]);
    const pkgMap = new Map(pkgRows.map(p => [p.id, p]));
    return {
      items: records.map(m => presentCloudModel(m, pkgMap)),
      supportedProtocols: Object.keys(supportedProtocols),
      protocolKinds: supportedProtocols,
    };
  });

  route(app, 'POST', '/v1/platform/cloud-models', {
    ...adminOpts,
    summary: 'Save and hot-load a cloud AI model bound to API packages or standalone endpoint',
    body: object({
      id: modelIdSchema,
      label: text(100, 1),
      protocol: choice(...Object.keys(supportedProtocols)),
      model: text(200, 1),
      baseUrl: text(500, 0),
      apiKey: text(500, 0),
      packageIds: array(text(64, 1), 20, 0),
      streamText: bool,
      vision: bool,
      reasoning: choice(...reasoningModes),
      reasoningFlag: { ...text(48), pattern: reasoningFlagPattern },
      creditCost: { ...integer(0, 1000000), type: ['integer', 'null'] },
      priority: integer(1, 9999),
      tier: choice('flash', 'standard', 'pro'),
      vendorNote: text(200, 0),
      enabled: bool,
    }, ['id', 'label', 'protocol', 'model']),
  }, async (request, reply) => {
    requireSuperAdmin(request);
    const b = request.body;
    const { saved, pkgMap } = await db.transaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('cloud-model'), hashtext($1))", [b.id]);
      const other = providers.get('model:' + b.id);
      if (other && !other.cloudRegistry) throw new ApiError(409, 'MODEL_ALIAS_CONFLICT', '该别名已被其他模型配置占用');
      const existing = await row(tx, 'SELECT base_url, api_key_cipher, key_hint, stream_text, vision, reasoning, reasoning_flag, credit_cost, priority, tier, vendor_note, package_ids, enabled FROM cloud_model_registry WHERE id = $1', [b.id]);
      const pkgRows = await rows(tx, 'SELECT * FROM cloud_api_packages ORDER BY priority ASC, id ASC');
      const pkgMap = new Map(pkgRows.map(p => [p.id, p]));
      const packageIds = b.packageIds !== undefined
        ? [...new Set(b.packageIds.map(s => s.trim()).filter(Boolean))]
        : (Array.isArray(existing?.package_ids) ? existing.package_ids : []);
      if (packageIds.some(pid => !pkgMap.has(pid))) {
        throw invalid('绑定的套餐 ID 不存在，请刷新页面后重试');
      }
      const rawUrl = (b.baseUrl || '').trim();
      const baseUrl = rawUrl || existing?.base_url || (packageIds.length ? pkgMap.get(packageIds[0]).base_url : '');
      if (!packageIds.length && !baseUrl) {
        throw invalid('请至少勾选一个 API 套餐渠道，或填写独立的 Base URL');
      }
      const rawKey = (b.apiKey || '').trim();
      if ((rawKey || existing?.api_key_cipher) && !secretHex && !stateDir) {
        throw new ApiError(503, 'MODEL_VAULT_NOT_CONFIGURED', '请先为服务配置持久的模型密钥保管库，再保存供应商密钥。');
      }
      const apiKeyCipher = rawKey ? vault.seal('cloud-model/' + b.id, rawKey) : (existing?.api_key_cipher ?? null);
      const keyHint = rawKey ? maskKey(rawKey) : (existing?.key_hint ?? '');
      const reasoning = b.reasoning ?? existing?.reasoning ?? 'off';
      const reasoningFlag = b.reasoningFlag ??
        (reasoning === 'chat-completions-flag' ? existing?.reasoning_flag ?? undefined : undefined);
      try { modelChatOptions(b.protocol, { reasoning, reasoningFlag }); }
      catch { throw invalid('请核对推理模式与协议。参数模式仅支持 Chat Completions，并需要有效的供应商推理字段名。'); }
      const creditCost = b.creditCost !== undefined ? b.creditCost : (existing?.credit_cost ?? null);
      const priority = b.priority ?? existing?.priority ?? 100;
      const tier = b.tier ?? existing?.tier ?? 'standard';
      const vendorNote = b.vendorNote !== undefined ? b.vendorNote.trim() : (existing?.vendor_note ?? '');
      const candidate = {
        id: b.id, label: b.label.trim(), protocol: b.protocol, model: b.model.trim(),
        base_url: baseUrl, api_key_cipher: apiKeyCipher, package_ids: packageIds,
        stream_text: b.streamText ?? existing?.stream_text ?? true,
        vision: b.vision ?? existing?.vision ?? false,
        reasoning, reasoning_flag: reasoningFlag ?? null,
        credit_cost: creditCost, priority, tier, vendor_note: vendorNote,
        enabled: b.enabled ?? existing?.enabled ?? true,
      };
      if (!candidate.label) throw invalid('请填写模型显示名称');
      if (candidate.enabled) {
        const hasEnabledPkg = !packageIds.length || packageIds.some(pid => pkgMap.get(pid)?.enabled);
        if (hasEnabledPkg) {
          try {
            const built = buildModelWithPackages(vault, candidate, pkgMap);
            if (!built) throw new Error('empty');
          } catch {
            throw invalid('模型参数校验失败，请检查协议、上游模型名、所选套餐或独立密钥/Base URL。');
          }
        }
      }

      const saved = await row(tx, `INSERT INTO cloud_model_registry
        (id, label, protocol, model, base_url, api_key_cipher, key_hint, stream_text, vision, reasoning, reasoning_flag, credit_cost, priority, tier, vendor_note, package_ids, enabled, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::jsonb, $17, now())
        ON CONFLICT (id) DO UPDATE SET
          label = excluded.label, protocol = excluded.protocol, model = excluded.model, base_url = excluded.base_url,
          api_key_cipher = excluded.api_key_cipher, key_hint = excluded.key_hint,
          stream_text = excluded.stream_text, vision = excluded.vision, reasoning = excluded.reasoning, reasoning_flag = excluded.reasoning_flag,
          credit_cost = excluded.credit_cost, priority = excluded.priority, tier = excluded.tier, vendor_note = excluded.vendor_note,
          package_ids = excluded.package_ids, enabled = excluded.enabled, updated_at = now()
        RETURNING *`,
      [b.id, candidate.label, candidate.protocol, candidate.model, candidate.base_url, apiKeyCipher, keyHint,
        candidate.stream_text, candidate.vision, candidate.reasoning, candidate.reasoning_flag,
        candidate.credit_cost, candidate.priority, candidate.tier, candidate.vendor_note, JSON.stringify(packageIds), candidate.enabled]);
      return { saved, pkgMap };
    });
    await refreshCloudModelProviders(db, providers);
    return reply.code(201).send(presentCloudModel(saved, pkgMap));
  });

  route(app, 'PATCH', '/v1/platform/cloud-models/:id', {
    ...adminOpts,
    summary: 'Quickly toggle enabled state, rename label, adjust credit pricing, display order or bound packages',
    params: object({ id: modelIdSchema }),
    body: object({
      label: text(100, 1),
      enabled: bool,
      vision: bool,
      streamText: bool,
      creditCost: { ...integer(0, 1000000), type: ['integer', 'null'] },
      priority: integer(1, 9999),
      tier: choice('flash', 'standard', 'pro'),
      vendorNote: text(200, 0),
      packageIds: array(text(64, 1), 20, 0),
    }, []),
  }, async request => {
    requireSuperAdmin(request);
    const { id } = request.params;
    const b = request.body;
    const { saved, pkgMap } = await db.transaction(async tx => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('cloud-model'), hashtext($1))", [id]);
      const existing = await row(tx, 'SELECT * FROM cloud_model_registry WHERE id = $1', [id]);
      if (!existing) throw notFound('Cloud model');
      const pkgRows = await rows(tx, 'SELECT * FROM cloud_api_packages ORDER BY priority ASC, id ASC');
      const pkgMap = new Map(pkgRows.map(p => [p.id, p]));
      const packageIds = b.packageIds !== undefined
        ? [...new Set(b.packageIds.map(s => s.trim()).filter(Boolean))]
        : (Array.isArray(existing.package_ids) ? existing.package_ids : []);
      if (packageIds.some(pid => !pkgMap.has(pid))) throw invalid('包含不存在的套餐 ID');
      const next = {
        ...existing,
        label: b.label !== undefined ? b.label.trim() : existing.label,
        enabled: b.enabled !== undefined ? b.enabled : existing.enabled,
        vision: b.vision !== undefined ? b.vision : existing.vision,
        stream_text: b.streamText !== undefined ? b.streamText : existing.stream_text,
        credit_cost: b.creditCost !== undefined ? b.creditCost : existing.credit_cost,
        priority: b.priority !== undefined ? b.priority : existing.priority,
        tier: b.tier !== undefined ? b.tier : existing.tier,
        vendor_note: b.vendorNote !== undefined ? b.vendorNote.trim() : existing.vendor_note,
        package_ids: packageIds,
      };
      if (!next.label) throw invalid('模型显示名称不能为空');
      const saved = await row(tx, `UPDATE cloud_model_registry SET
        label = $2, enabled = $3, vision = $4, stream_text = $5,
        credit_cost = $6, priority = $7, tier = $8, vendor_note = $9, package_ids = $10::jsonb, updated_at = now()
        WHERE id = $1 RETURNING *`,
      [id, next.label, next.enabled, next.vision, next.stream_text,
        next.credit_cost, next.priority, next.tier, next.vendor_note, JSON.stringify(packageIds)]);
      return { saved, pkgMap };
    });
    await refreshCloudModelProviders(db, providers);
    return presentCloudModel(saved, pkgMap);
  });

  route(app, 'DELETE', '/v1/platform/cloud-models/:id', {
    ...adminOpts,
    summary: 'Delete and unload a cloud AI model',
    params: object({ id: modelIdSchema }),
  }, async request => {
    requireSuperAdmin(request);
    const { id } = request.params;
    const deleted = await row(db, 'DELETE FROM cloud_model_registry WHERE id = $1 RETURNING id', [id]);
    if (!deleted) throw notFound('Cloud model');
    if (providers.get('model:' + id)?.cloudRegistry) providers.delete('model:' + id);
    return { deleted: id };
  });
}
