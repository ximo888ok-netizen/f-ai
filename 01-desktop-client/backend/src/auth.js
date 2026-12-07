
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { canonicalEmail, canonicalPhone, canonicalUsername } from './auth-identifiers.js';
import { consumeCaptcha, registerAuthVerification, verifyContactCodes } from './auth-verification.js';
import { row, rows } from './db.js';
import { checkMobileSession, enrollMobile, registerMobileAccess } from './mobile-access.js';
import { recordMemberEvent } from './workspace-database.js';
import { ApiError, choice, invalid, notFound, object, route, text, uuid } from './http.js';

const derive = promisify(scrypt);
const emailSchema = { ...text(254, 3), format: 'email' };
const passwordSchema = text(128, 10);
const codeSchema = { type: 'string', pattern: '^[0-9]{6}$' };
const contactFields = {
  username: text(128), phone: text(32), email: emailSchema, password: passwordSchema,
  flowId: uuid, phoneCode: codeSchema, emailCode: codeSchema,
};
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
  return studioCookie + '=' + token + '; Path=/v1; HttpOnly; SameSite=Lax' +
    (maxAge === undefined ? '' : '; Max-Age=' + maxAge) +
    (request.protocol === 'https' ? '; Secure' : '');
}
function sessionResponse(request, reply, session) {
  if (!studioRequest(request)) return session;
  const { token, ...identity } = session;
  reply.header('set-cookie', cookieHeader(request, token));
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

export async function getWorkspaces(db, accountId) {
  return rows(db, 'SELECT w.id, w.name, w.kind, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.account_id = $1 AND m.state=\'active\' ORDER BY m.created_at, w.id', [accountId]);
}

async function createSession(db, account, mobile = false, available = false) {
  await db.query(`DELETE FROM sessions WHERE token_hash IN (
    SELECT token_hash FROM sessions WHERE expires_at <= now()
    ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
  )`);
  const token = (mobile ? 'mobile_' : '') + secret();
  const expiresAt = new Date(Date.now() + 24 * 3600 * 1000);
  if (mobile) await db.transaction(tx => enrollMobile(tx,account.id,digest(token),expiresAt,available));
  else await db.query('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES ($1, $2, $3)', [digest(token), account.id, expiresAt]);
  return {
    token,
    expiresAt,
    account: { id: account.id, email: account.email, displayName: account.display_name, type: account.account_type },
    workspaces: await getWorkspaces(db, account.id),
  };
}

async function insertWorkspaceAccount(connection, { username, phone, email, password, displayName, type, workspaceName }) {
  const account = await row(connection, `INSERT INTO accounts
    (id,username,phone,email,password_hash,display_name,account_type,phone_verified_at,email_verified_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,now(),now()) RETURNING id,email,display_name,account_type`,
  [randomUUID(), username, phone, email, await hashPassword(password), displayName, type]);
  const workspaceId = randomUUID();
  await connection.query('INSERT INTO workspaces (id, kind, name) VALUES ($1, $2, $3)', [workspaceId, type, workspaceName]);
  await connection.query("INSERT INTO memberships (workspace_id, account_id, role) VALUES ($1, $2, 'owner')", [workspaceId, account.id]);
  await connection.query('INSERT INTO wallets (workspace_id, account_id) VALUES ($1, $2)', [workspaceId, account.id]);
  return account;
}

export const desktopTrialAccountId = '56f2b7e6-ac62-41d8-843c-31c30a65160e';

export function registerAuth(app, db, verification, desktopTrial = false, mobileAvailable = true) {
  if (desktopTrial) {
    app.post('/v1/auth/desktop-trial', {
      config: authLimit,
      schema: {body:object({identifier:text(128), password:text(128)})},
    }, async (request, reply) => {
      requireStudioTransport(request);
      const { identifier, password } = request.body;
      if (identifier.normalize('NFKC').trim() !== '10086' || password !== '10086') throw invalidCredentials();
      const session = await db.transaction(async tx => {
        await tx.query('LOCK TABLE accounts IN SHARE ROW EXCLUSIVE MODE');
        const otherAccount = await row(tx, 'SELECT 1 FROM accounts WHERE id <> $1 LIMIT 1', [desktopTrialAccountId]);
        if (otherAccount) throw new ApiError(409, 'EXISTING_ACCOUNTS', 'Sign in with your existing account');
        let account = await row(tx, 'SELECT id,email,display_name,account_type FROM accounts WHERE id=$1', [desktopTrialAccountId]);
        const { rows: spaces } = await tx.query(`SELECT w.id, m.role, m.state FROM workspaces w
          LEFT JOIN memberships m ON m.workspace_id=w.id AND m.account_id=$1 LIMIT 2`, [desktopTrialAccountId]);
        const trialWorkspace = spaces.length === 1 && spaces[0].role === 'owner' && spaces[0].state === 'active';
        if (account ? !trialWorkspace : spaces.length > 0) {
          throw new ApiError(409, 'EXISTING_ACCOUNTS', 'Sign in with your existing account');
        }
        if (!account) {
          account = await row(tx, `INSERT INTO accounts (id,email,password_hash,display_name,account_type)
            VALUES ($1,$2,$3,$4,'enterprise') RETURNING id,email,display_name,account_type`,
            [desktopTrialAccountId, 'trial@desktop.invalid', await hashPassword(secret()), '本机体验用户']);
          const workspaceId = randomUUID();
          await tx.query("INSERT INTO workspaces (id,kind,name) VALUES ($1,'enterprise',$2)", [workspaceId,'本机内测工作区']);
          await tx.query("INSERT INTO memberships (workspace_id,account_id,role) VALUES ($1,$2,'owner')", [workspaceId,desktopTrialAccountId]);
          await tx.query('INSERT INTO wallets (workspace_id,account_id) VALUES ($1,$2)', [workspaceId,desktopTrialAccountId]);
        }
        return createSession(tx, account);
      });
      return sessionResponse(request, reply, session);
    });
  }
  registerAuthVerification(app, db, verification);
  app.decorateRequest('account', null);
  app.decorateRequest('sessionHash', null);
  app.decorateRequest('mobileSession', false);
  app.decorateRequest('context', null);
  app.decorate('authenticate', async request => {
    const authorization = request.headers.authorization ?? '';
    const bearer = /^Bearer ((?:mobile_)?[A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1];
    const cookie = !authorization && studioRequest(request)
      ? /(?:^|;\s*)fai_studio_session=([A-Za-z0-9_-]{43})(?=;|$)/.exec(request.headers.cookie ?? '')?.[1]
      : null;
    if (!bearer && !cookie) throw new ApiError(401, 'UNAUTHENTICATED', 'A valid session is required');
    if (cookie) requireStudioTransport(request);
    const hash = digest(bearer ?? cookie);
    const account = await row(db, 'SELECT a.id, a.email, a.display_name, a.account_type, a.mobile_access, s.mobile FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = $1 AND s.expires_at > now()', [hash]);
    if (!account) throw new ApiError(401, 'UNAUTHENTICATED', 'A valid session is required');
    if (account.mobile) checkMobileSession(request,mobileAvailable && account.mobile_access);
    const expectedAccount = request.headers['x-fai-studio-account'];
    const bootstrap = request.routeOptions.url === '/v1/auth/me' && expectedAccount === undefined;
    if (cookie && !bootstrap && expectedAccount !== account.id) {
      throw new ApiError(401, 'STUDIO_ACCOUNT_CHANGED', 'Refresh Studio to confirm the active account');
    }
    request.account = { id: account.id, email: account.email, displayName: account.display_name, type: account.account_type };
    request.sessionHash = hash;
    request.mobileSession = account.mobile;
  });
  app.decorate('authenticateWorkspace', async request => {
    await app.authenticate(request);
    const workspaceId = request.headers['x-workspace-id'];
    const membership = await row(db, 'SELECT m.role, m.state, w.kind FROM memberships m JOIN workspaces w ON w.id = m.workspace_id WHERE m.account_id = $1 AND m.workspace_id = $2', [request.account.id, workspaceId]);
    if (!membership) throw notFound('Workspace');
    if (membership.state !== 'active') throw new ApiError(403, 'MEMBER_SUSPENDED', 'Workspace membership is suspended');
    request.context = { workspaceId, accountId: request.account.id, ...membership };
  });

  registerMobileAccess(app, db, mobileAvailable);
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
      const account = await insertWorkspaceAccount(tx, { ...identity, displayName, workspaceName: workspaceName || displayName });
      return createSession(tx, account);
    }).catch(identityConflict);
    return reply.code(201).send(sessionResponse(request, reply, session));
  });

  route(app, 'POST', '/v1/auth/upgrade', {
    auth: false, tags, config: authLimit, summary: 'Add verified login identifiers to a legacy account',
    body: object(contactFields),
  }, async (request, reply) => {
    if (request.headers[studioSessionHeader]) requireStudioTransport(request);
    const identity = validatedIdentity(request.body);
    const session = await verifyContactCodes(db, identity, async tx => {
      const account = await row(tx, `SELECT id,email,display_name,account_type,password_hash FROM accounts
        WHERE email=$1 AND username IS NULL AND phone IS NULL FOR UPDATE`, [identity.email]);
      if (!(await checkPassword(identity.password, account?.password_hash)) || !account) throw invalidCredentials();
      await tx.query(`UPDATE accounts SET username=$2,phone=$3,email_verified_at=now(),phone_verified_at=now()
        WHERE id=$1`, [account.id, identity.username, identity.phone]);
      return createSession(tx, account);
    }).catch(identityConflict);
    return sessionResponse(request, reply, session);
  });

  route(app, 'POST', '/v1/auth/login', {
    auth: false, tags, config: authLimit, summary: 'Create a session',
    body: object({ identifier: text(128), password: passwordSchema, captchaId: uuid, captchaAnswer: text(16), mobile:{type:'boolean'} },
      ['identifier','password','captchaId','captchaAnswer']),
  }, async (request, reply) => {
    if (request.headers[studioSessionHeader]) requireStudioTransport(request);
    const { identifier, password, captchaId, captchaAnswer } = request.body;
    await consumeCaptcha(db, captchaId, captchaAnswer);
    const input = identifier.trim();
    const isPhone = /^\+|^[0-9]+$/.test(input);
    const value = isPhone ? canonicalPhone(input) : canonicalUsername(input);
    const account = await row(db, `SELECT id,email,display_name,account_type,password_hash FROM accounts
      WHERE ${isPhone ? 'phone' : 'username'}=$1`, [value]);
    if (!(await checkPassword(password, account?.password_hash)) || !account) throw invalidCredentials();
    if (request.body.mobile) {
      if (request.headers[studioSessionHeader]) throw invalid('Mobile sessions use a separate bearer credential');
      return createSession(db, account, true, mobileAvailable);
    }
    return sessionResponse(request, reply, await createSession(db, account));
  });

  route(app, 'GET', '/v1/auth/me', { tenant: false, tags, summary: 'Get account and available workspaces' },
    async request => {
      const workspaces = await getWorkspaces(db, request.account.id);
      const saved = await row(db, 'SELECT preferred_workspace_id AS id FROM accounts WHERE id = $1', [request.account.id]);
      return { account: request.account, workspaces,
        preferredWorkspaceId: workspaces.find(workspace => workspace.id === saved?.id)?.id ?? null };
    });

  route(app, 'PATCH', '/v1/auth/me', {tenant:false,tags,summary:'Change the signed-in account display name',
    body:object({displayName:text(100)}), response:{200:object({displayName:text(100)})}}, async request => {
    const displayName=request.body.displayName.trim();
    if (!displayName) throw invalid('displayName cannot be blank');
    return db.transaction(async tx=>{
      const saved=await row(tx,'UPDATE accounts SET display_name=$2 WHERE id=$1 AND display_name<>$2 RETURNING id',
        [request.account.id,displayName]);
      if(saved){
        const workspaces=await rows(tx,'SELECT r.workspace_id FROM workspace_database_routes r JOIN memberships m USING(workspace_id) WHERE m.account_id=$1 ORDER BY r.workspace_id',[saved.id]);
        for(const w of workspaces)await recordMemberEvent(tx,w.workspace_id,saved.id,'member.profile-updated',randomUUID(),{});
      }
      return {displayName};
    });
  });

  route(app,'GET','/v1/auth/sessions',{tenant:false,tags,summary:'List active sign-ins for your account',
    response:{200:object({items:{type:'array',items:object({current:{type:'boolean'},mobile:{type:'boolean'},expiresAt:{type:'string',format:'date-time'}})}})}},
    async req=>({items:await rows(db,'SELECT token_hash=$2 AS current,mobile,expires_at AS "expiresAt" FROM sessions WHERE account_id=$1 AND expires_at>now() ORDER BY expires_at DESC',[req.account.id,req.sessionHash])}));

  route(app, 'PUT', '/v1/auth/workspace', { tenant: false, tags, summary: 'Set the preferred Studio workspace',
    body: object({ workspaceId: uuid }) }, async (request, reply) => {
    const saved = await row(db, "UPDATE accounts SET preferred_workspace_id = $2 WHERE id = $1 AND EXISTS " +
      "(SELECT 1 FROM memberships WHERE account_id = $1 AND workspace_id = $2 AND state = 'active') RETURNING id",
    [request.account.id, request.body.workspaceId]);
    if (!saved) throw notFound('Workspace');
    reply.code(204).send();
  });

  route(app, 'POST', '/v1/auth/logout', { tenant: false, tags, summary: 'Revoke the current session' },
    async (request, reply) => {
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [request.sessionHash]);
      if (studioRequest(request)) reply.header('set-cookie', cookieHeader(request, '', 0));
      reply.code(204).send();
    });

}
