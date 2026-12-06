import { publishWorkspaceUpdate } from './workspace-updates.js';

// Used by the browser and the generated Nginx config. A draft stays on the user
// API while its review lives on the admin API. Task events live with the worker.
const adminNamespaces = ['auth', 'platform', 'merchant', 'admin', 'workspaces', 'invitations',
  'workspace/database', 'members', 'projects', 'agency', 'feedback'];
export const adminApiPattern = '^/v1/(' + [
  '(' + adminNamespaces.join('|') + ')(/|$)',
  'diagnostics($|/(queue|alerts)$)',
  'studio/pinduoduo-drafts/[^/]+/reviews$',
].join('|') + ')';
export const adminApiPath = new RegExp(adminApiPattern);

if (typeof window !== 'undefined') window.sessionStorage?.removeItem('fai.live.session');
export const workspaceKey = 'fai.live.workspace';
const bearerKey = 'fai.bearer.token';

const TOKEN_ISSUE_PATHS = new Set(['/v1/auth/login', '/v1/auth/register', '/v1/auth/upgrade', '/v1/auth/desktop-trial']);

export function studioConfig() {
  return globalThis.__FAI_CONFIG__ || {};
}

export function getBearerToken() {
  try { return globalThis.sessionStorage?.getItem(bearerKey) || ''; } catch { return ''; }
}

export function setBearerToken(token) {
  try {
    if (token) globalThis.sessionStorage?.setItem(bearerKey, token);
    else globalThis.sessionStorage?.removeItem(bearerKey);
  } catch {}
}

function splitPathAndQuery(url) {
  const s = String(url || '');
  const q = s.indexOf('?');
  return q >= 0 ? s.slice(0, q) : s;
}

export function resolveApiUrl(url) {
  const raw = String(url || '');
  const path = splitPathAndQuery(raw);
  const serviceStatus = ['/health', '/ready', '/version'].includes(path);
  if (!path.startsWith('/v1/') && !serviceStatus) return raw;
  const cfg = studioConfig();
  const isAdminRoute = adminApiPath.test(path);
  const base = String((isAdminRoute ? cfg.adminApiBaseUrl || cfg.apiBaseUrl : cfg.apiBaseUrl) || '').replace(/\/+$/, '');
  if (!base || base === globalThis.location?.origin) return raw;
  return base + raw;
}

export function isSplitOrigin(targetUrl = '/v1/auth/me') {
  const resolved = resolveApiUrl(targetUrl);
  if (/^https?:\/\//i.test(resolved)) {
    try { return new URL(resolved).origin !== globalThis.location?.origin; } catch { return true; }
  }
  return studioConfig().authMode === 'bearer';
}

export function workbenchHref(route) {
  const destination = studioConfig().workbenchUrl;
  const url = new URL(destination || '/', globalThis.location.origin);
  url.hash = route;
  return destination ? url.href : url.pathname + url.hash;
}

export function applyCrossAppLinks() {
  if (typeof document === 'undefined') return;
  const cfg = studioConfig();
  for (const [path, target] of [['/#home', workbenchHref('home')], ['/merchant', cfg.merchantUrl], ['/platform', cfg.platformUrl]]) {
    if (target) document.querySelectorAll(`a[href="${path}"]`).forEach(link => { link.href = target; });
  }
}

export async function requestStudio(url, { accountId, workspaceId, method = 'GET', body, raw = false, signal } = {}) {
  const targetUrl = resolveApiUrl(url);
  const crossOrigin = /^https?:\/\//i.test(targetUrl) && (() => {
    try { return new URL(targetUrl).origin !== globalThis.location?.origin; } catch { return true; }
  })();
  const useBearer = studioConfig().authMode === 'bearer' || crossOrigin;

  const headers = {};
  if (!useBearer) {
    headers['x-fai-studio-session'] = 'cookie';
    if (accountId) headers['x-fai-studio-account'] = accountId;
  } else {
    const token = getBearerToken();
    if (token) headers.authorization = 'Bearer ' + token;
  }
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  if (body !== undefined) headers['content-type'] = 'application/json';

  let response;
  try {
    response = await fetch(targetUrl, {
      method,
      headers,
      credentials: crossOrigin ? 'omit' : 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw Object.assign(new Error('网络连接中断，请检查网络后重试。', { cause: error }), { code: 'STUDIO_OFFLINE' });
  }
  if (!response.ok) {
    if (response.status === 401 && useBearer) setBearerToken('');
    const data = (await response.json().catch(() => ({}))).error ?? {};
    const retryAfter = Number(response.headers.get('Retry-After'));
    throw Object.assign(new Error(data.message ?? 'HTTP ' + response.status), data, { status: response.status, retryAfter });
  }
  const result = raw ? response : response.status === 204 ? null : await response.json();
  const path = splitPathAndQuery(url);
  if (useBearer && !raw) {
    if (TOKEN_ISSUE_PATHS.has(path) && result?.token) setBearerToken(result.token);
    else if (path === '/v1/auth/logout') setBearerToken('');
  }
  if(method==='PATCH'&&path==='/v1/settings'&&result?.preferences){
    document.dispatchEvent(new CustomEvent('studio-preferences-saved',{detail:{accountId,workspaceId,patch:body}}));
  }
  const accepted = method === 'POST' && path === '/v1/invitations/accept';
  const targetWorkspace = accepted ? (raw ? await response.clone().json() : result).workspaceId : workspaceId;
  publishWorkspaceUpdate(targetWorkspace, url, method, body?.sharedWithMerchant === true);
  return result;
}
