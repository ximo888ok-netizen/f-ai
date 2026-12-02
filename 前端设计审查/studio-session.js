import { publishWorkspaceUpdate } from './workspace-updates.js';

globalThis.sessionStorage?.removeItem('fai.live.session');
export const workspaceKey = 'fai.live.workspace';

export async function requestStudio(url, { accountId, workspaceId, method = 'GET', body, raw = false, signal } = {}) {
  const headers = { 'x-fai-studio-session': 'cookie' };
  if (accountId) headers['x-fai-studio-account'] = accountId;
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  if (body !== undefined) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(url, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw Object.assign(new Error('网络连接中断，请检查网络后重试。', { cause: error }), { code: 'STUDIO_OFFLINE' });
  }
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))).error ?? {};
    const retryAfter = Number(response.headers.get('Retry-After'));
    throw Object.assign(new Error(data.message ?? 'HTTP ' + response.status), data, { status: response.status, retryAfter });
  }
  const result = raw ? response : response.status === 204 ? null : await response.json();
  // Accepting an invitation changes the joined workspace, even from a personal session.
  const accepted = method === 'POST' && url === '/v1/invitations/accept';
  const targetWorkspace = accepted ? (raw ? await response.clone().json() : result).workspaceId : workspaceId;
  publishWorkspaceUpdate(targetWorkspace, url, method, body?.sharedWithMerchant === true);
  return result;
}
