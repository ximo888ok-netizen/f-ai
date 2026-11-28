
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { canonicalEmail, canonicalPhone, canonicalUsername } from './auth-identifiers.js';
import { consumeCaptcha, registerAuthVerification, verifyContactCodes } from './auth-verification.js';
import { row, rows } from './db.js';
import { ApiError, choice, invalid, notFound, object, route, text, uuid } from './http.js';
import { ledgerEntry } from './wallet.js';

const derive = promisify(scrypt);
const emailSchema = { ...text(254, 3), format: 'email' };
const passwordSchema = text(128, 10);
const codeSchema = { type: 'string', pattern: '^[0-9]{6}$' };
const proofFields = {
  phone: text(32), email: emailSchema,
  flowId: uuid, phoneCode: codeSchema, emailCode: codeSchema,
};
const contactFields = { username: text(128), password: passwordSchema, ...proofFields };
const tags = ['Identity'];
const authLimit = { rateLimit: { max: 15, timeWindow: '1 minute' } };
const studioSessionHeader = 'x-fai-studio-session';
const studioCookie = 'fai_studio_session';

function studioRequest(request) {
  if (request.headers[studioSessionHeader] !== 'cookie') return false;
  const site = request.headers['sec-fetch-site'];
  const origin = request.headers.origin;
  return (!site || site === 'same-origin') &&
    (!origin || origin === request.protocol + '://' + request.host);
}

function requireStudioTransport(request) {
  const loopback = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.host) &&
    /^(?:127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(request.raw.socket.remoteAddress ?? '');
  if (!studioRequest(request) || (request.protocol !== 'https' && !loopback)) {
    throw new ApiError(403, 'STUDIO_SESSION_ORIGIN', 'Studio cookie sessions require a same-origin HTTPS connection');
  }
}
function cookieHeader(request, token, maxAge) {
  return studioCookie + '=' + token + '; Path=/v1; HttpOnly; SameSite=Lax; Max-Age=' + maxAge +
    (request.protocol === 'https' ? '; Secure' : '');
}
function sessionResponse(request, reply, session) {
  if (!studioRequest(request)) return session;
  const { token, ...identity } = session;
  reply.header('set-cookie', cookieHeader(request, token, 24 * 3600));
  return { ...identity, token: null };
}


export const digest = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const invalidCredentials = () => new ApiError(401, 'UNAUTHENTICATED', 'Invalid account credentials');

function validatedIdentity(body) {
  return { ...body, username: canonicalUsername(body.username), email: canonicalEmail(body.email), phone: canonicalPhone(body.phone) };
}

function identityConflict(error) {
  if (error.code === '23505') {
    if (error.constraint === 'accounts_username_key') throw new ApiError(409, 'USERNAME_IN_USE', 'Username is already registered');
    if (error.constraint === 'accounts_phone_key') throw new ApiError(409, 'PHONE_IN_USE', 'Phone is already registered');
    if (error.constraint === 'accounts_email_key') throw new ApiError(409, 'EMAIL_IN_USE', 'Email is already registered');
  }
  throw error;
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(password, salt, 64);
  return salt + ':' + hash.toString('hex');
}

async function checkPassword(password, stored) {
  const [salt, hash] = (stored ?? ('0'.repeat(32) + ':' + '0'.repeat(128))).split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await derive(password, salt, expected.length);
  return timingSafeEqual(actual, expected);
}

async function changeStoredPassword(tx, accountId, password) {
  await tx.query('UPDATE accounts SET password_hash=$2 WHERE id=$1', [accountId, await hashPassword(password)]);
  await tx.query('DELETE FROM sessions WHERE account_id=$1', [accountId]);
}

export async function getWorkspaces(db, accountId) {
  return rows(db, 'SELECT w.id, w.name, w.kind, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.account_id = $1 AND m.state=\'active\' ORDER BY m.created_at, w.id', [accountId]);
}

async function createSession(db, account) {
  await db.query(`DELETE FROM sessions WHERE token_hash IN (
    SELECT token_hash FROM sessions WHERE expires_at <= now()
    ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
  )`);
  const token = secret();
  const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);
  await db.query('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)', [digest(token), account.id, expiresAt]);
  return {
    token,
    expiresAt,
    account: { id: account.id, email: account.email, displayName: account.display_name, type: account.account_type },
    workspaces: await getWorkspaces(db, account.id),
  };
}

async function insertWorkspaceAccount(connection, { username, phone = null, email, passwordHash, displayName,
  type, workspaceName, initialCredits = 0 }) {
  const account = await row(connection, `INSERT INTO accounts
    (id,username,phone,email,password_hash,display_name,account_type,phone_verified_at,email_verified_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,CASE WHEN $3::text IS NOT NULL THEN now() END,
      CASE WHEN $3::text IS NOT NULL THEN now() END) RETURNING id,email,display_name,account_type`,
  [randomUUID(), username, phone, email, passwordHash, displayName, type]);
  const workspaceId = randomUUID();
  await connection.query('INSERT INTO workspaces (id, kind, name) VALUES ($1, $2, $3)', [workspaceId, type, workspaceName]);
  await connection.query("INSERT INTO memberships (workspace_id, account_id, role) VALUES ($1, $2, 'owner')", [workspaceId, account.id]);
  await connection.query('INSERT INTO wallets (workspace_id, account_id, balance) VALUES ($1, $2, $3)',
    [workspaceId, account.id, initialCredits]);
  if (initialCredits) await ledgerEntry(connection, workspaceId, account.id, 'first-account', 'credit', initialCredits);
  return { account, workspaceId };
}

export async function createFirstWorkspaceOwner(db, { username, email, password, workspaceName, initialCredits = 0 }) {
  username = canonicalUsername(username);
  email = canonicalEmail(email);
  if (typeof password !== 'string' || password.length < 10 || password.length > 128 || /[\u0000\r\n]/.test(password)) {
    throw invalid('Password must contain 10 to 128 characters');
  }
  const name = workspaceName?.trim();
  if (!name || name.length > 100) throw invalid('Workspace name must contain 1 to 100 characters');
  if (!Number.isInteger(initialCredits) || initialCredits < 0 || initialCredits > 1000000) {
    throw invalid('Initial credits must be an integer from 0 to 1000000');
  }
  const passwordHash = await hashPassword(password);
  return db.transaction(async tx => {
    await tx.query('LOCK TABLE accounts IN SHARE ROW EXCLUSIVE MODE');
    if (await row(tx, 'SELECT 1 FROM accounts LIMIT 1')) {
      throw new ApiError(409, 'FIRST_ACCOUNT_EXISTS', 'The identity database already contains an account');
    }
    const { account, workspaceId } = await insertWorkspaceAccount(tx, {
      username, email, passwordHash, displayName: username, type: 'enterprise', workspaceName: name, initialCredits,
    });
    return { accountId: account.id, workspaceId };
  });
}

export function registerAuth(app, db, verification) {
  registerAuthVerification(app, db, verification);
  app.decorateRequest('account', null);
  app.decorateRequest('sessionHash', null);
  app.decorateRequest('context', null);
  app.decorate('authenticate', async request => {
    const authorization = request.headers.authorization ?? '';
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1];
    const cookie = !authorization && studioRequest(request)
      ? /(?:^|;\s*)fai_studio_session=([A-Za-z0-9_-]{43})(?=;|$)/.exec(request.headers.cookie ?? '')?.[1]
      : null;
    if (!bearer && !cookie) throw new ApiError(401, 'UNAUTHENTICATED', 'A valid session is required');
    if (cookie) requireStudioTransport(request);
    const hash = digest(bearer ?? cookie);
    const account = await row(db, 'SELECT a.id, a.email, a.display_name, a.account_type FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = $1 AND s.expires_at > now()', [hash]);
    if (!account) throw new ApiError(401, 'UNAUTHENTICATED', 'A valid session is required');
    request.account = { id: account.id, email: account.email, displayName: account.display_name, type: account.account_type };
    request.sessionHash = hash;
  });
  app.decorate('authenticateWorkspace', async request => {
    await app.authenticate(request);
    const workspaceId = request.headers['x-workspace-id'];
    const membership = await row(db, 'SELECT m.role, m.state, w.kind FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.account_id = $1 AND m.workspace_id = $2', [request.account.id, workspaceId]);
    if (!membership) throw notFound('Workspace');
    if (membership.state !== 'active') throw new ApiError(403, 'MEMBER_SUSPENDED', 'Workspace membership is suspended');
    request.context = { workspaceId, accountId: request.account.id, ...membership };
  });

  route(app, 'POST', '/v1/auth/register', {
    auth: false, tags, config: authLimit, summary: 'Register an account and create its initial workspace',
    body: object({ ...contactFields, type: choice('personal', 'enterprise', 'agent'), displayName: text(100), workspaceName: text(100) },
      [...Object.keys(contactFields), 'type']),
  }, async (request, reply) => {
    if (request.headers[studioSessionHeader]) requireStudioTransport(request);
    const identity = validatedIdentity(request.body);
    const displayName = identity.displayName?.trim() ?? identity.username;
    if (!displayName) throw invalid('displayName cannot be blank');
    const workspaceName = identity.workspaceName?.trim();
    if (identity.type === 'enterprise' && !workspaceName) throw invalid('workspaceName is required for enterprise registration');
    const session = await verifyContactCodes(db, identity, async tx => {
      const { account } = await insertWorkspaceAccount(tx, {
        ...identity, passwordHash: await hashPassword(identity.password), displayName, workspaceName: workspaceName || displayName,
      });
      return createSession(tx, account);
    }).catch(identityConflict);
    reply.code(201);
    return sessionResponse(request, reply, session);
  });

  route(app, 'POST', '/v1/auth/upgrade', {
    auth: false, tags, config: authLimit, summary: 'Add verified login identifiers to a legacy account',
    body: object(contactFields),
  }, async (request, reply) => {
    if (request.headers[studioSessionHeader]) requireStudioTransport(request);
    const identity = validatedIdentity(request.body);
    const session = await verifyContactCodes(db, identity, async tx => {
      const account = await row(tx, `SELECT id,email,display_name,account_type,password_hash FROM accounts
        WHERE email=$1 AND phone IS NULL FOR UPDATE`, [identity.email]);
      if (!(await checkPassword(identity.password, account?.password_hash)) || !account) throw invalidCredentials();
      await tx.query(`UPDATE accounts SET username=$2,phone=$3,email_verified_at=now(),phone_verified_at=now()
        WHERE id=$1`, [account.id, identity.username, identity.phone]);
      return createSession(tx, account);
    }).catch(identityConflict);
    return sessionResponse(request, reply, session);
  });

  route(app, 'POST', '/v1/auth/reset-password', {
    auth: false, tags, config: authLimit, summary: 'Reset a password using two verified contacts',
    body: object({ ...proofFields, password: passwordSchema }),
    response: { 204: { type: 'null', description: 'No content' } },
  }, async (request, reply) => {
    if (request.headers[studioSessionHeader]) requireStudioTransport(request);
    const { email, phone, password } = request.body;
    const changed = await verifyContactCodes(db, { ...request.body, purpose: 'recovery' }, async tx => {
      const account = await row(tx, `SELECT id FROM accounts WHERE email=$1 AND phone=$2
        AND email_verified_at IS NOT NULL AND phone_verified_at IS NOT NULL FOR UPDATE`,
      [canonicalEmail(email), canonicalPhone(phone)]);
      if (!account) return false;
      await changeStoredPassword(tx, account.id, password);
      return true;
    });
    if (!changed) throw new ApiError(400, 'PASSWORD_RECOVERY_UNAVAILABLE', 'No recoverable account was found for the verified contacts');
    if (studioRequest(request)) reply.header('set-cookie', cookieHeader(request, '', 0));
    reply.code(204).send();
  });

  route(app, 'POST', '/v1/auth/change-password', {
    tenant: false, tags, config: authLimit, summary: 'Change your password and revoke existing sessions',
    body: object({ currentPassword: passwordSchema, newPassword: passwordSchema }),
    response: { 204: { type: 'null', description: 'No content' } },
  }, async (request, reply) => {
    const { currentPassword, newPassword } = request.body;
    if (currentPassword === newPassword) throw invalid('Use a different new password');
    await db.transaction(async tx => {
      const { id } = request.account;
      const account = await row(tx, 'SELECT password_hash FROM accounts WHERE id=$1 FOR UPDATE', [id]);
      if (!(await checkPassword(currentPassword, account?.password_hash)) || !account) {
        throw new ApiError(403, 'INVALID_CURRENT_PASSWORD', 'The current password is incorrect');
      }
      await changeStoredPassword(tx, id, newPassword);
    });
    if (studioRequest(request)) reply.header('set-cookie', cookieHeader(request, '', 0));
    reply.code(204).send();
  });

  route(app, 'POST', '/v1/auth/login', {
    auth: false, tags, config: authLimit, summary: 'Create a session',
    body: object({ identifier: text(128), password: passwordSchema, captchaId: uuid, captchaAnswer: text(16) }),
  }, async (request, reply) => {
    if (request.headers[studioSessionHeader]) requireStudioTransport(request);
    const { identifier, password, captchaId, captchaAnswer } = request.body;
    await consumeCaptcha(db, captchaId, captchaAnswer);
    const input = identifier.trim();
    const isPhone = /^\+|^[0-9]+$/.test(input);
    const value = isPhone ? canonicalPhone(input) : canonicalUsername(input);
    const session = await db.transaction(async tx => {
      const account = await row(tx, `SELECT id,email,display_name,account_type,password_hash FROM accounts
        WHERE ${isPhone ? 'phone' : 'username'}=$1 FOR UPDATE`, [value]);
      if (!(await checkPassword(password, account?.password_hash)) || !account) throw invalidCredentials();
      return createSession(tx, account);
    });
    return sessionResponse(request, reply, session);
  });

  route(app, 'GET', '/v1/auth/me', { tenant: false, tags, summary: 'Get account and available workspaces' },
    async request => ({ account: request.account, workspaces: await getWorkspaces(db, request.account.id) }));

  route(app, 'POST', '/v1/auth/logout', { tenant: false, tags, summary: 'Revoke the current session' },
    async (request, reply) => {
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [request.sessionHash]);
      if (studioRequest(request)) reply.header('set-cookie', cookieHeader(request, '', 0));
      reply.code(204).send();
    });

}
