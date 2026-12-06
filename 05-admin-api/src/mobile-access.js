import { row } from './db.js';
import { ApiError, bool, object, route } from './http.js';

const readable = new Set(['/v1/auth/me', '/v1/projects', '/v1/tasks', '/v1/tasks/:id',
  '/v1/agent/conversations', '/v1/agent/conversations/:id', '/v1/assets/generated', '/v1/assets/:id/content']);
const denied = () => new ApiError(403, 'MOBILE_ACCESS_DISABLED', '请先在工作台设备连接设置中允许移动设备远程连接。');

export function checkMobileSession(request, enabled) {
  const path = request.routeOptions.url;
  if (request.method === 'POST' && path === '/v1/auth/logout') return;
  if (!enabled) throw denied();
  if (request.method !== 'GET' || !readable.has(path)) {
    throw new ApiError(403, 'MOBILE_READ_ONLY', '移动设备连接仅允许查看任务、分组、会话和产物。');
  }
}

export async function enrollMobile(tx, accountId, tokenHash, expiresAt, available) {
  // Serialize enrollment against revocation. Enabling access again requires a fresh sign-in.
  const account = await row(tx, 'SELECT mobile_access FROM accounts WHERE id=$1 FOR SHARE', [accountId]);
  if (!available || !account?.mobile_access) throw denied();
  await tx.query('INSERT INTO sessions(token_hash,account_id,expires_at,mobile) VALUES($1,$2,$3,true)', [tokenHash,accountId,expiresAt]);
}

export function registerMobileAccess(app, db, available) {
  const options = { tenant:false, tags:['Identity'] };
  const endpoint = '/v1/auth/mobile-access';
  route(app, 'GET', endpoint, { ...options, summary:'Read your mobile companion connection policy' }, async request => {
    const policy = await row(db, 'SELECT mobile_access AS enabled FROM accounts WHERE id=$1', [request.account.id]);
    return {enabled:available && policy.enabled, available};
  });
  route(app, 'PUT', endpoint, { ...options, summary:'Allow or revoke mobile companion sessions', body:object({enabled:bool}) }, request =>
    db.transaction(async tx => {
      const { enabled } = request.body;
      if (!available && enabled) throw new ApiError(409,'MOBILE_LOCAL_ONLY','当前服务仅在本机运行。');
      await tx.query('UPDATE accounts SET mobile_access=$2 WHERE id=$1', [request.account.id,enabled]);
      if (!enabled) await tx.query('DELETE FROM sessions WHERE account_id=$1 AND mobile', [request.account.id]);
      return {enabled,available};
    }));
}
