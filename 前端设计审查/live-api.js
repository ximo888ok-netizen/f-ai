export async function getAll(api, endpoint) {
  const items = [];
  const delimiter = endpoint.includes('?') ? '&' : '?';
  for (let offset = 0; ; offset += 100) {
    const page = (await api(endpoint + delimiter + 'limit=100&offset=' + offset)).items;
    items.push(...page);
    if (page.length < 100) return items;
  }
}

export function scopedStudioApi(request, signal, workspaceId, accountId) {
  const pendingReads = new Map();
  function api(url, options) {
    const scoped = { signal: signal, workspaceId, ...options, accountId };
    if (options) {
      if (options.method && options.method !== 'GET') pendingReads.clear();
      return request(url, scoped);
    }
    if (pendingReads.has(url)) return pendingReads.get(url);
    const result = request(url, scoped).finally(() => {
      if (pendingReads.get(url) === result) pendingReads.delete(url);
    });
    pendingReads.set(url, result);
    return result;
  }
  return api;
}
