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
    throw new Error('无法连接后端，请检查服务后重试。');
  }
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))).error ?? {};
    const retryAfter = Number(response.headers.get('Retry-After'));
    throw Object.assign(new Error(data.message ?? 'HTTP ' + response.status), data, { status: response.status, retryAfter });
  }
  if (url !== '/v1/feedback' || body?.sharedWithMerchant === true) publishWorkspaceUpdate(workspaceId, url, method);
  if (raw) return response;
  return response.status === 204 ? null : response.json();
}
