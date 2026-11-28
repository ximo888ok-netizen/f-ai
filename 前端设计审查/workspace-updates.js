// The receiving tab rereads its own authorized APIs. Never broadcast records or session credentials.
let channel;
const sharedResources = [
  'merchant','admin/workspace','members','projects','invitations','tasks','desk-shops','library','plugins',
  'knowledge/bases','credits/members','feedback','voice/realtime/sessions','studio/products',
  'studio/categories','studio/transfers','studio/pinduoduo','customer-service/quick-replies',
].map(resource => '/v1/' + resource);
function updates() {
  if (!channel && typeof window !== 'undefined' && window.BroadcastChannel) {
    try { channel = new window.BroadcastChannel('fai.workspace.updates'); } catch { /* Separate tabs can still refresh manually. */ }
  }
  return channel;
}

export function publishWorkspaceUpdate(workspaceId, path, method) {
  if (!workspaceId || !['POST','PUT','PATCH','DELETE'].includes(method)) return;
  if (!sharedResources.some(root => path === root || path.startsWith(root + '/'))) return;
  try { updates()?.postMessage({workspaceId, merchant:Boolean(document.querySelector('#merchantContent'))}); } catch { /* Saving already succeeded. */ }
}

export function listenWorkspaceUpdates(ctx, merchant) {
  const stream = updates();
  if (!stream) return;
  let button;
  stream.addEventListener('message', ({data}) => {
    if (data?.workspaceId !== ctx.workspace.id || (!merchant && !data.merchant) || button || !ctx.active()) return;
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
