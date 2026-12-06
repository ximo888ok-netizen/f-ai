import { submitStudioTask } from './live-api.js';
import { confirmDialog, h, link, uid } from './live-ui.js';
import { videoLimits, videoTaskInput } from './live-video-prompt-options.js';
import { describeError } from './studio-errors.js';

const directories = new WeakMap();

function directory(ctx) {
  if (!directories.has(ctx)) {
    directories.set(ctx, Promise.all([ctx.api('/v1/models'), ctx.api('/v1/plugins')])
      .catch(error => { directories.delete(ctx); throw error; }));
  }
  return directories.get(ctx);
}

export function shotTaskInputs(kind, model, shot, board, voice, capability) {
  if (kind === 'audio') {
    if (!shot.vo?.trim() || !voice.trim()) throw new Error('请填写本镜口播和音色。');
    return { capabilityId: 'model.speech', mode: 'workflow', modelId: model.id,
      parameters: { input: shot.vo.trim(), voice: voice.trim() } };
  }
  if (!shot.assetId || !shot.visual?.trim()) throw new Error('请先为本镜选择商品图并填写画面提示。');
  const limits = videoLimits(model, 'frame', capability);
  const duration = limits.durations.find(n => n >= shot.dur) ?? limits.durations.at(-1);
  const prompt = [shot.visual, shot.motion, (shot.negative || board.prompts?.negative) &&
    '避免：' + (shot.negative || board.prompts.negative)].filter(Boolean).join('\n');
  if (prompt.length > limits.promptMax) throw new Error('画面与负向提示合计超过该模型的长度限制。');
  return videoTaskInput({ capabilityId: 'video.from-image', modelId: model.id, prompt,
    asset: { id: shot.assetId }, duration, ratio: limits.ratios.includes('9:16') ? '9:16' :
      limits.ratios.includes(board.brief.ratio) ? board.brief.ratio : undefined });
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes), n => n.toString(16).padStart(2, '0')).join('');
}

// Persist only the task receipt. Prompts and media stay in the storyboard and asset library.
function mountKind(host, ctx, board, index, onChange, identity, kind, models, capability) {
  const video = kind === 'video';
  const title = video ? '镜头视频' : '镜头配音';
  const field = video ? 'videoAssetId' : 'audioAssetId';
  const shot = board.shots[index];
  const key = ['fai:product-shot', ctx.workspace.id, ctx.account.id, ...identity, kind].join(':');
  const container = document.createElement('fieldset');
  host.append(container);
  container.innerHTML = '<legend>' + title + '</legend>' +
    (models.length && capability?.available ? '<label>模型<select data-model>' +
      models.map(m => '<option value="' + h(m.id) + '">' + h(m.name || m.model || m.id) + '</option>').join('') + '</select></label>' +
      (video ? '' : '<label>音色<input data-voice maxlength="100" value="alloy"></label>') +
      '<button type="button" data-create>生成' + title + '（' + h(capability.cost) + ' 积分）</button>' :
      '<span>当前工作区未配置可用的' + title + '模型。</span>') +
    '<button type="button" data-status hidden>查询原任务</button><button type="button" data-apply hidden>应用到本镜</button>' +
    '<span data-task-link></span><p role="status"></p>';
  const find = selector => container.querySelector(selector);
  let receipt;
  try { receipt = JSON.parse(localStorage.getItem(key)); } catch { /* A fresh attempt remains available. */ }
  let busy = false;
  const current = () => ctx.active() && container.isConnected;
  const sourceSignature = () => digest(video
    ? [shot.assetId, shot.visual, shot.motion, shot.negative || board.prompts?.negative, shot.dur, board.brief.ratio]
    : [shot.vo]);
  const refresh = find('[data-status]'), create = find('[data-create]'), apply = find('[data-apply]');
  const setStatus = value => { find('[role=status]').textContent = value; };
  function controls() {
    refresh.hidden = !receipt;
    refresh.disabled = busy;
    apply.hidden = !receipt?.assetId;
    apply.disabled = busy;
    if (create) create.disabled = busy;
    find('[data-task-link]').innerHTML = receipt?.taskId ? link('任务详情', 'tasks/' + encodeURIComponent(receipt.taskId)) : '';
  }
  function persist() {
    localStorage.setItem(key, JSON.stringify(receipt));
    controls();
  }
  function observe(task) {
    receipt.taskId = task.id;
    receipt.state = task.state;
    receipt.uncertain = task.errorCode === 'PROVIDER_OUTCOME_UNKNOWN';
    if (task.state === 'succeeded' && task.result?.mediaType === (video ? 'video/mp4' : 'audio/mpeg')) {
      receipt.assetId = task.result.assetId;
    }
    persist();
    setStatus(receipt.assetId ? '已生成并归档，可应用到本镜。' : task.state === 'succeeded' ?
      '供应商已返回结果，但没有可合成的归档素材。请检查下载域名和任务详情。' :
      task.errorCode ? describeError({ code: task.errorCode, message: task.errorCode }) :
      '任务已提交，可查询进度或打开任务详情。');
  }
  async function lookup() {
    if (receipt.taskId) return ctx.api('/v1/tasks/' + encodeURIComponent(receipt.taskId));
    return (await ctx.api('/v1/tasks?idempotencyKey=' + encodeURIComponent(receipt.key) + '&limit=1')).items[0];
  }
  function bind(button, operation) {
    button?.addEventListener('click', async () => {
      if (busy) return;
      busy = true;
      controls();
      try { await operation(); }
      catch (error) { if (current()) setStatus(describeError(error)); }
      finally { busy = false; if (current()) controls(); }
    });
  }
  bind(refresh, async () => {
    const task = await lookup();
    if (!current()) return;
    if (task) observe(task);
    else setStatus('尚未查到已接收的任务，可以用原参数重新提交。');
  });
  bind(create, async () => {
    const model = models.find(m => m.id === find('[data-model]').value);
    const payload = shotTaskInputs(kind, model, shot, board, find('[data-voice]')?.value ?? '', capability);
    const signature = await digest([key, payload]);
    const source = await sourceSignature();
    if (receipt && (!receipt.state || ['queued','running'].includes(receipt.state) || receipt.uncertain)) {
      const task = await lookup();
      if (!current()) return;
      if (task) { observe(task); return; }
      if (receipt.signature !== signature) throw new Error('原提交回执待核对，请恢复原参数或先检查任务中心。');
    }
    const seconds = payload.parameters.options?.durationSeconds;
    const info = seconds ? '请求模型生成 ' + seconds + ' 秒，合成时对齐本镜 ' + shot.dur + ' 秒。' : '';
    if (!await confirmDialog('生成' + title, info + '本次任务将预占 ' + capability.cost + ' 积分。', '确认生成') || !current()) return;
    if (!receipt || receipt.signature !== signature || receipt.state) {
      // Two tabs submitting the initial attempt receive the same idempotency key.
      const retry = receipt?.signature === signature && receipt.state;
      receipt = { signature, source, key: retry ? uid() : 'shot:' + signature };
    }
    persist();
    let task;
    try {
      task = await submitStudioTask(ctx, { ...payload, idempotencyKey: receipt.key });
    } catch (error) {
      // A definite pre-submission rejection is safe to correct. Preserve ambiguous responses for lookup.
      if ([400,402,403,404,413,422,429].includes(error.status) || error.code === 'INSUFFICIENT_CREDITS') {
        receipt = null;
        localStorage.removeItem(key);
      }
      throw error;
    }
    observe(task);
  });
  bind(apply, async () => {
    if (!receipt?.assetId) return;
    if (receipt.source !== await sourceSignature()) throw new Error('本镜内容在提交后已修改，请为当前内容重新生成。');
    await onChange({ [field]: receipt.assetId });
    if (current()) setStatus('已应用到本镜。');
  });
  controls();
  if (receipt) setStatus(receipt.assetId ? '已归档的任务产物可应用到本镜。' : '有一笔已有提交，可以查询原任务。');
}

export async function mountShotModels(host, ctx, board, index, onChange, options = {}) {
  if (!host || !board.shots[index]) return;
  try {
    const [models, plugins] = await directory(ctx);
    if (!ctx.active() || !host.isConnected) return;
    const identity = [options.boardId, options.shotKey || board.shots[index].id];
    if (identity.some(value => !value)) throw new Error('保存镜头标识后即可生成。');
    host.replaceChildren();
    for (const [kind, id] of [['video','video.from-image'], ['audio','model.speech']]) {
      const plugin = [...plugins.items, plugins.models].find(p => p.capabilities.some(c => c.id === id));
      const capability = plugin?.enabled && plugin.capabilities.find(c => c.id === id);
      mountKind(host, ctx, board, index, onChange, identity, kind,
        models.items.filter(m => m.capabilities.includes(id)), capability);
    }
  } catch (error) { if (ctx.active() && host.isConnected) host.textContent = describeError(error); }
}
