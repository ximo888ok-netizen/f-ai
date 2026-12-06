// The receiving tab rereads its own authorized APIs. Never broadcast records or session credentials.
let channel;
const modelReaders = new WeakMap();
const views = new WeakMap();

function viewUpdates(ctx) {
  if(views.has(ctx.signal))return views.get(ctx.signal);
  let edits=0,button,firstKind;
  const mark=()=>{edits++;};
  for(const event of ['input','change'])document.addEventListener(event,mark,{signal:ctx.signal});
  function notice(kind){
    if(!ctx.active())return;
    if(button){
      if(kind!==firstKind){firstKind='multiple';button.textContent='工作区有多项更新 · 重新读取';}
      return;
    }
    firstKind=kind;
    button=document.createElement('button');
    button.type='button';button.className='smallbtn workspace-refresh-notice';
    button.textContent=labels.get(kind)+'有更新 · 重新读取';
    button.title='使用当前账号重新读取最新状态';
    button.onclick=async()=>{
      const reader=modelReaders.get(ctx.signal);
      if(firstKind!=='model-added'||!reader){ctx.reload();return;}
      try{
        if(await reader(true) && ctx.active() && firstKind==='model-added'){button?.remove();button=undefined;}
      }catch{if(ctx.active())button.textContent='模型读取失败 · 重试';}
    };
    document.body.append(button);
  }
  ctx.signal.addEventListener('abort',()=>button?.remove(),{once:true});
  const view={edits:()=>edits,notice};views.set(ctx.signal,view);return view;
}

export function onModelAdded(ctx, apply, locked = () => false, { initialize = false } = {}) {
  let version = 0;
  let fingerprint;
  const view=viewUpdates(ctx);
  const reread = async (manual = false, opening = false) => {
    if (!opening && locked()) return false;
    const request = ++version;
    const startEdits=view.edits();
    const directory = await ctx.api('/v1/models');
    if (!ctx.active() || request !== version) return true;
    const next = JSON.stringify(directory.items);
    if (next === fingerprint) return true;
    const catalog = await ctx.api('/v1/plugins');
    if (!ctx.active() || request !== version) return true;
    if (!opening && (locked() || (manual ? view.edits()!==startEdits : view.edits()>0))) {view.notice('model-added');return false;}
    apply(directory.items, catalog);
    fingerprint = next;
    return true;
  };
  // The composer has no choices until the first read completes. Keep background
  // refreshes behind that read, including on rapid focus changes and re-entry.
  const ready = initialize ? reread(false, true) : Promise.resolve();
  async function refresh(manual = false) {
    await ready.catch(() => {});
    return ctx.active() && reread(manual, initialize && fingerprint === undefined);
  }
  modelReaders.set(ctx.signal, refresh);
  // Separate browsers do not share BroadcastChannel. Refresh on return and while a picker stays visible.
  let reading = false;
  const check = async () => {
    if (reading || document.hidden || !ctx.active() || locked()) return;
    reading = true;
    try { await refresh(); } catch { /* Keep the current form on transient connectivity errors. */ }
    finally { reading = false; }
  };
  window.addEventListener('focus', check, {signal:ctx.signal});
  document.addEventListener('visibilitychange', check, {signal:ctx.signal});
  // The fingerprint represents choices actually applied to this form. A model
  // created between the page read and this initial read must still reach the UI.
  if (!initialize) void check();
  const timer = setInterval(check, 45000);
  ctx.signal.addEventListener('abort', () => clearInterval(timer), {once:true});
  return { ready, refresh };
}
// Keep identifiers, form values and reply contents out of the channel. Some POSTs
// (searches, exports, OAuth handshakes and previews) don't change shared records.
const changes = [
  ['model-added','模型目录',/^POST merchant\/models$/],
  ['model-credentials','模型凭据',/^PATCH merchant\/models\/[^/]+\/credentials$/],
  ['knowledge','知识库',/^(POST|PUT|PATCH|DELETE) knowledge\/bases(?:\/|$)/],
  ['library','专家与技能',/^(POST|PUT|DELETE) library(?:\/|$)/],
  ['rights','权利通知',/^POST rights\/notices(?:\/[^/]+\/actions)?$/],
  ['feishu','飞书回复',/^PUT channels\/feishu\/[^/]+\/inbox\/[^/]+\/replies\/[^/]+$/],
  ['draft-review','商品草稿审核',/^(?:POST studio\/pinduoduo-drafts\/[^/]+\/reviews|PATCH merchant\/draft-reviews\/[^/]+)$/],
  ['feedback','共享反馈',/^(?:POST feedback|PUT merchant\/feedback\/[^/]+\/[^/]+\/reply)$/],
  ['features','企业功能',/^PUT (?:merchant\/features\/[^/]+|plugins\/[^/]+\/state)$/],
  ['connections','服务连接',/^(PUT|POST) merchant\/connections\//],
  ['members','企业成员',/^(PATCH members\/|(?:POST|PUT|DELETE) invitations(?:\/|$))/],
  ['projects','项目授权',/^(POST|PUT|PATCH|DELETE) projects(?:\/|$)/],
  ['credits','积分与额度',/^(?:POST admin\/workspace\/credits\/adjust|PUT credits\/members\/[^/]+\/limit)$/],
  ['activity','执行记录',/^(?:POST tasks(?:\/[^/]+\/(?:cancel|regenerate))?|(?:PUT|DELETE) voice\/realtime\/sessions\/[^/]+)$/],
  ['schedules','定时任务',/^POST schedules(?:\/[^/]+\/cancel)?$/],
  ['shops','企业店铺',/^(?:POST desk-shops(?:\/authorization\/complete)?|PATCH desk-shops\/[^/]+)$/],
  ['products','商品档案',/^(?:POST studio\/(?:products(?:\/import)?|categories)|(?:PUT|PATCH|DELETE) studio\/(?:products|categories)\/[^/]+)$/],
  ['commerce','运营台账',/^(?:POST studio\/pinduoduo\/books(?:\/[^/]+\/records\/.+\/(?:import|confirm))?|PUT studio\/pinduoduo\/books\/[^/]+\/records\/[^/]+)$/],
  ['quick-replies','客服话术',/^(POST|PUT|PATCH|DELETE) customer-service\/quick-replies(?:\/|$)/],
  ['copy-rules','文案规则',/^PUT copywriting\/rules\/[^/]+$/],
];
const labels = new Map(changes.map(([kind,label])=>[kind,label]));
function updates() {
  if (!channel && typeof window !== 'undefined' && window.BroadcastChannel) {
    try { channel = new window.BroadcastChannel('fai.workspace.updates'); } catch { /* Separate tabs can still refresh manually. */ }
  }
  return channel;
}

export function publishWorkspaceUpdate(workspaceId, path, method, sharedFeedback = false) {
  if (!workspaceId || method === 'GET' || !path.startsWith('/v1/')) return;
  const resource = path.slice(4).split('?')[0];
  if (resource === 'feedback' && !sharedFeedback) return;
  const mutation = method + ' ' + resource;
  const change = changes.find(([, , pattern]) => pattern.test(mutation));
  if (!change) return;
  try { updates()?.postMessage({workspaceId, kind:change[0]}); } catch { /* Saving already succeeded. */ }
}

export function listenWorkspaceUpdates(ctx, merchant) {
  const view=viewUpdates(ctx);
  const stream = updates();
  if (!stream) return;
  stream.addEventListener('message', async ({data}) => {
    if (data?.workspaceId !== ctx.workspace.id || !labels.has(data.kind) || !ctx.active()) return;
    if (!merchant && data.kind === 'feishu' && !ctx.manager) return;
    if (!merchant && data.kind === 'model-added' && !view.edits()) {
      try { if (await modelReaders.get(ctx.signal)?.()) return; } catch { /* Offer a manual reread below. */ }
    }
    if (!ctx.active()) return;
    view.notice(data.kind);
  }, {signal:ctx.signal});
}
