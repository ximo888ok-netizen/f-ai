import { randomUUID } from 'node:crypto';
import { row, rows } from '../db.js';
import { ApiError, notFound } from '../http.js';

export const CS_PLATFORMS = ['pdd', 'douyin', 'qianniu'];

const PUBLIC_COLUMNS = [
  'id', 'workspace_id AS "workspaceId"', 'platform', 'platform_shop_id AS "platformShopId"',
  'shop_name AS "shopName"', 'shop_logo AS "shopLogo"', 'account_name AS "accountName"',
  'platform_user_id AS "platformUserId"', 'account_role AS "accountRole"', 'cookie_count AS "cookieCount"',
  'cookie_cipher IS NOT NULL AS "hasCookies"', 'password_cipher IS NOT NULL AS "hasPassword"',
  'status', 'ai_enabled AS "aiEnabled"', 'settings',
  'last_login_at AS "lastLoginAt"', 'last_checked_at AS "lastCheckedAt"',
  'last_error AS "lastError"', 'created_at AS "createdAt"', 'updated_at AS "updatedAt"',
].join(', ');

const scopeFor = (workspaceId, shopId) => `${workspaceId.toLowerCase()}/cs-shop/${shopId}`;

function normalizeCookieEntry(item) {
  if (!item || typeof item !== 'object') return null;
  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name) return null;
  const value = item.value === undefined || item.value === null ? '' : String(item.value);
  const entry = {
    name,
    value,
    domain: typeof item.domain === 'string' ? item.domain.trim() : '',
    path: typeof item.path === 'string' && item.path.trim() ? item.path.trim() : '/',
    secure: item.secure === true,
    httpOnly: item.httpOnly === true,
  };
  if (typeof item.sameSite === 'string' && item.sameSite) entry.sameSite = item.sameSite;
  if (typeof item.expirationDate === 'number' && Number.isFinite(item.expirationDate) && item.expirationDate > 0) {
    entry.expirationDate = item.expirationDate;
  }
  return entry;
}

function finalizeParsedCookies(cookieList) {
  const valid = cookieList.map(normalizeCookieEntry).filter(Boolean);
  if (!valid.length) throw new ApiError(400, 'INVALID_COOKIE', '未能解析出有效的 Cookie 键值对');
  const sorted = [...valid].sort((a, b) => Number(a.domain.startsWith('.')) - Number(b.domain.startsWith('.')));
  const cookiesMap = {};
  for (const cookie of sorted) cookiesMap[cookie.name] = cookie.value;
  const entries = Object.entries(cookiesMap);
  if (!entries.length) throw new ApiError(400, 'INVALID_COOKIE', 'Cookie 键名为空');
  const cookieHeader = entries.map(([k, v]) => `${k}=${v}`).join('; ');
  return { cookiesMap, cookieList: valid, cookieHeader, count: entries.length };
}

/**
 * Parses cookie strings (JSON array, JSON map, or `k=v; k2=v2`) and cookie arrays/maps.
 */
export function parseCookieInput(input) {
  if (Array.isArray(input)) return finalizeParsedCookies(input);
  if (input && typeof input === 'object') {
    if (Array.isArray(input.cookieList)) return finalizeParsedCookies(input.cookieList);
    const list = Object.entries(input).map(([name, value]) => ({ name, value: String(value ?? '') }));
    return finalizeParsedCookies(list);
  }
  if (typeof input !== 'string' || !input.trim()) {
    throw new ApiError(400, 'INVALID_COOKIE', 'Cookie 内容不能为空');
  }
  const text = input.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return finalizeParsedCookies(parsed);
      if (parsed && typeof parsed === 'object') return parseCookieInput(parsed);
    } catch (error) {
      if (error instanceof ApiError) throw error;
    }
  }
  const list = [];
  for (const part of text.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    list.push({ name: trimmed.slice(0, eq).trim(), value: trimmed.slice(eq + 1).trim() });
  }
  return finalizeParsedCookies(list);
}

export async function listCsShops(db, workspaceId, platform = null) {
  if (platform) {
    if (!CS_PLATFORMS.includes(platform)) throw new ApiError(400, 'INVALID_PLATFORM', '不支持的客服平台');
    return rows(
      db,
      `SELECT ${PUBLIC_COLUMNS} FROM cs_shops WHERE workspace_id = $1 AND platform = $2 ORDER BY created_at DESC, shop_name`,
      [workspaceId, platform],
    );
  }
  return rows(
    db,
    `SELECT ${PUBLIC_COLUMNS} FROM cs_shops WHERE workspace_id = $1 ORDER BY platform, created_at DESC, shop_name`,
    [workspaceId],
  );
}

export async function getCsShop(db, workspaceId, id) {
  const shop = await row(db, `SELECT ${PUBLIC_COLUMNS} FROM cs_shops WHERE workspace_id = $1 AND id = $2`, [workspaceId, id]);
  if (!shop) throw notFound('CS shop');
  return shop;
}

export async function readCsShopCredentials(db, vault, workspaceId, id) {
  const secretRow = await row(
    db,
    'SELECT id, platform, platform_shop_id AS "platformShopId", cookie_cipher AS "cookieCipher", password_cipher AS "passwordCipher" FROM cs_shops WHERE workspace_id = $1 AND id = $2',
    [workspaceId, id],
  );
  if (!secretRow) throw notFound('CS shop');
  const scope = scopeFor(workspaceId, secretRow.id);
  let parsed = { cookiesMap: {}, cookieList: [], cookieHeader: '', count: 0 };
  if (secretRow.cookieCipher) {
    const raw = JSON.parse(vault.open(scope, secretRow.cookieCipher));
    parsed = parseCookieInput(Array.isArray(raw.cookieList) && raw.cookieList.length ? raw.cookieList : raw.cookiesMap ?? raw);
  }
  const password = secretRow.passwordCipher ? vault.open(scope, secretRow.passwordCipher) : null;
  return { ...parsed, password, platform: secretRow.platform, platformShopId: secretRow.platformShopId };
}

export async function upsertCsShop(db, vault, workspaceId, payload) {
  if (!CS_PLATFORMS.includes(payload.platform)) throw new ApiError(400, 'INVALID_PLATFORM', '不支持的客服平台');
  const platformShopId = String(payload.platformShopId ?? '').trim();
  if (!platformShopId) throw new ApiError(400, 'INVALID_SHOP', '缺少平台店铺标识');

  const parsed = payload.cookies ? parseCookieInput(payload.cookies) : null;
  let targetId = payload.shopId ?? null;
  const accountRole = payload.accountRole === 'ops' ? 'ops' : 'cs';

  if (targetId) {
    const existing = await row(
      db,
      'SELECT id, platform, platform_shop_id AS "platformShopId", account_role AS "accountRole" FROM cs_shops WHERE workspace_id = $1 AND id = $2',
      [workspaceId, targetId],
    );
    if (!existing) throw notFound('CS shop');
    if (existing.platform !== payload.platform || (existing.platformShopId && existing.platformShopId !== platformShopId)) {
      throw new ApiError(409, 'SHOP_ID_MISMATCH', '登录的平台店铺与当前绑定店铺不一致，请核对账号后重试');
    }
  } else {
    const byIdentity = await row(
      db,
      'SELECT id FROM cs_shops WHERE workspace_id = $1 AND platform = $2 AND platform_shop_id = $3 AND account_role = $4',
      [workspaceId, payload.platform, platformShopId, accountRole],
    );
    targetId = byIdentity?.id ?? randomUUID();
  }

  const scope = scopeFor(workspaceId, targetId);
  const cookieCipher = parsed
    ? vault.seal(scope, JSON.stringify({ cookiesMap: parsed.cookiesMap, cookieList: parsed.cookieList }))
    : null;
  const passwordCipher = typeof payload.password === 'string' && payload.password
    ? vault.seal(scope, payload.password)
    : null;

  const existingById = await row(db, 'SELECT id FROM cs_shops WHERE workspace_id = $1 AND id = $2', [workspaceId, targetId]);
  if (existingById) {
    return row(
      db,
      `UPDATE cs_shops
       SET shop_name = COALESCE(NULLIF($3, ''), shop_name),
           shop_logo = COALESCE(NULLIF($4, ''), shop_logo),
           account_name = COALESCE(NULLIF($5, ''), account_name),
           platform_user_id = COALESCE(NULLIF($6, ''), platform_user_id),
           cookie_cipher = COALESCE($7, cookie_cipher),
           password_cipher = COALESCE($8, password_cipher),
           cookie_count = COALESCE($9, cookie_count),
           status = COALESCE($10, status),
           ai_enabled = COALESCE($11, ai_enabled),
           settings = COALESCE($12::jsonb, settings),
           last_login_at = CASE WHEN $7 IS NOT NULL THEN now() ELSE last_login_at END,
           last_checked_at = now(),
           last_error = '',
           updated_at = now()
       WHERE workspace_id = $1 AND id = $2
       RETURNING ${PUBLIC_COLUMNS}`,
      [
        workspaceId, targetId,
        payload.shopName?.trim() ?? '', payload.shopLogo?.trim() ?? '',
        payload.accountName?.trim() ?? '', String(payload.platformUserId ?? '').trim(),
        cookieCipher, passwordCipher, parsed?.count ?? null,
        payload.status ?? (cookieCipher ? 'logged_in' : null),
        payload.aiEnabled ?? null,
        payload.settings ? JSON.stringify(payload.settings) : null,
      ],
    );
  }

  return row(
    db,
    `INSERT INTO cs_shops (
       id, workspace_id, platform, platform_shop_id, shop_name, shop_logo, account_name, platform_user_id, account_role,
       cookie_cipher, password_cipher, cookie_count, status, ai_enabled, settings, last_login_at, last_checked_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,now(),now())
     RETURNING ${PUBLIC_COLUMNS}`,
    [
      targetId, workspaceId, payload.platform, platformShopId,
      payload.shopName?.trim() || platformShopId, payload.shopLogo?.trim() ?? '',
      payload.accountName?.trim() ?? '', String(payload.platformUserId ?? '').trim(), accountRole,
      cookieCipher, passwordCipher, parsed?.count ?? 0,
      payload.status ?? (cookieCipher ? 'logged_in' : 'logged_out'),
      payload.aiEnabled === true,
      JSON.stringify(payload.settings ?? {}),
    ],
  );
}

export async function updateCsShopSettings(db, workspaceId, id, { shopName, aiEnabled, settings }) {
  const existing = await getCsShop(db, workspaceId, id);
  const nextSettings = settings ? { ...(existing.settings ?? {}), ...settings } : existing.settings ?? {};
  return row(
    db,
    `UPDATE cs_shops
     SET shop_name = COALESCE(NULLIF($3, ''), shop_name),
         ai_enabled = COALESCE($4, ai_enabled),
         settings = $5::jsonb,
         updated_at = now()
     WHERE workspace_id = $1 AND id = $2
     RETURNING ${PUBLIC_COLUMNS}`,
    [workspaceId, id, shopName?.trim() ?? '', aiEnabled ?? null, JSON.stringify(nextSettings)],
  );
}

export async function markCsShopStatus(db, workspaceId, id, { status, lastError = '' }) {
  const updated = await row(
    db,
    `UPDATE cs_shops
     SET status = $3, last_error = $4, last_checked_at = now(), updated_at = now()
     WHERE workspace_id = $1 AND id = $2
     RETURNING ${PUBLIC_COLUMNS}`,
    [workspaceId, id, status, String(lastError ?? '').slice(0, 500)],
  );
  if (!updated) throw notFound('CS shop');
  return updated;
}

export async function logoutCsShop(db, workspaceId, id) {
  const updated = await row(
    db,
    `UPDATE cs_shops
     SET cookie_cipher = NULL, cookie_count = 0, status = 'logged_out', last_error = '', updated_at = now()
     WHERE workspace_id = $1 AND id = $2
     RETURNING ${PUBLIC_COLUMNS}`,
    [workspaceId, id],
  );
  if (!updated) throw notFound('CS shop');
  return updated;
}

export async function deleteCsShop(db, workspaceId, id) {
  const deleted = await row(db, 'DELETE FROM cs_shops WHERE workspace_id = $1 AND id = $2 RETURNING id', [workspaceId, id]);
  if (!deleted) throw notFound('CS shop');
  return deleted;
}
