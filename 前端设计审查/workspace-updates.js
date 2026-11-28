// The receiving tab rereads its own authorized APIs. Never broadcast records or session credentials.
let channel;
const modelReaders = new WeakMap();

export function onModelAdded(ctx, apply, locked = () => false) {
  let version = 0;
  let fingerprint;
  const reread = async () => {
    if (locked()) return false;
    const request = ++version;
    const directory = await ctx.api('/v1/models');
    if (!ctx.active() || request !== version) return true;
    const next = JSON.stringify(directory.items);
    if (next === fingerprint) return true;
    const catalog = await ctx.api('/v1/plugins');
    if (!ctx.active() || request !== version) return true;
    if (locked()) return false;
    apply(directory.items, catalog);
    fingerprint = next;
    return true;
  };
  modelReaders.set(ctx.signal, reread);
  // Separate browsers do not share BroadcastChannel. Refresh on return and while a picker stays visible.
  let reading = false;
  const check = async () => {
    if (reading || document.hidden || !ctx.active() || locked()) return;
    reading = true;
    try { await reread(); } catch { /* Keep the current form on transient connectivity errors. */ }
    finally { reading = false; }
  };
  window.addEventListener('focus', check, {signal:ctx.signal});
  document.addEventListener('visibilitychange', check, {signal:ctx.signal});
  const timer = setInterval(check, 45000);
  ctx.signal.addEventListener('abort', () => clearInterval(timer), {once:true});
}
const sharedResources = [
  'merchant','admin/workspace','members','projects','invitations','tasks','desk-shops','library','plugins',
  'knowledge/bases','credits/members','feedback','voice/realtime/sessions','studio/products',
  'studio/categories','studio/transfers','studio/pinduoduo','customer-service/quick-replies',
  'copywriting/rules','schedules',
].map(resource => '/v1/' + resource);
function updates() {
  if (!channel && typeof window !== 'undefined' && window.BroadcastChannel) {
    try { channel = new window.BroadcastChannel('fai.workspace.updates'); } catch { /* Separate tabs can still refresh manually. */ }
  }
  return channel;
}

export function publishWorkspaceUpdate(workspaceId, path, method) {
  if (!workspaceId || !['POST','PUT','PATCH','DELETE'].includes(method)) return;
  const submittedDraft = /^\/v1\/studio\/pinduoduo-drafts\/[0-9a-f-]+\/reviews$/i.test(path);
  if (!submittedDraft && !sharedResources.some(root => path === root || path.startsWith(root + '/'))) return;
  const addedModel = method === 'POST' && path === '/v1/merchant/models';
  try { updates()?.postMessage({workspaceId, merchant:Boolean(document.querySelector('#merchantContent')), addedModel}); } catch { /* Saving already succeeded. */ }
}

export function listenWorkspaceUpdates(ctx, merchant) {
  const stream = updates();
  if (!stream) return;
  let button;
  stream.addEventListener('message', async ({data}) => {
    if (data?.workspaceId !== ctx.workspace.id || (!merchant && !data.merchant) || !ctx.active()) return;
    if (!merchant && data.addedModel) {
      try { if (await modelReaders.get(ctx.signal)?.()) return; } catch { /* Offer a manual reread below. */ }
    }
    if (button || !ctx.active()) return;
    button = document.createElement('button');
    button.type = 'button';
    button.className = 'smallbtn workspace-refresh-notice';
    button.textContent = '工作区有更新 · 重新读取';
    button.title = '从服务端重新载入当前页';
    button.onclick = () => ctx.reload();
    document.body.append(button);
  }, {signal:ctx.signal});
  ctx.signal.addEventListener('abort', () => button?.remove(), {once:true});
}
