import { waitForModelTask } from './live-agent-model.js';
import { submitStudioTask } from './live-api.js';
import { describeError } from './studio-errors.js';
import { uid } from './live-ui.js';
import { videoLimits, videoPlanSettings, videoTaskInput, videoTemplates } from './live-video-prompt-options.js';
import { readVideoSettings, updateVideoSettings } from './live-video-settings.js';
import { bindVideoQuickMedia } from './live-video-quick-media.js';
import { videoQuickView } from './live-video-quick-view.js';
import { bindVideoSkillCalls } from './media-skill-call.js';
import { bindVideoResult, frameVideoCapabilityId, loadFrameVideo, bindFrameModelAdditions, updateVideoProgress,
  videoTaskLink as taskLink, videoTaskPending as pending, videoTaskNeedsVerification as outcomeUnknown } from './live-video-workflow.js';

function scriptInput(input, maxLength) {
  return { capabilityId: 'model.chat', mode: 'workflow', parameters: { messages: [
    { role: 'system', content: '你是商品短视频编导。按镜头分行写可直接用于图生视频的成片脚本，描述镜头、主体动作、运镜、节奏与衔接。' +
      '脚本总长不超过 ' + maxLength + ' 字。你只收到文字，不能声称识别过图片。保留画面主体和商标，避免添加未提供的商品属性。' +
      '只输出脚本文字。' },
    { role: 'user', content: [videoPlanSettings(input),
      '生成时将提供用户指定的商品首帧。', input.notes ? '用户描述：' + input.notes : '编排一段适用于首帧商品的镜头，优先使用平稳运镜。'].filter(Boolean).join('\n') },
  ] } };
}

export async function videoQuickPage(ctx, plugin, wallet, planner, tasks) {
  let { capability, available, models, assets, recentIds } = await loadFrameVideo(ctx, plugin, tasks);
  if (!ctx.active()) return;
  ctx.html(videoQuickView(models, available));

  const root = document.querySelector('[data-video-quick]');
  const find = selector => root.querySelector(selector);
  const form = find('form');
  const controls = find('.quick-image-config');
  const fields = form.elements;
  const editor = find('[data-video-quick-script-text]');
  const submit = find('button[type="submit"]');
  const result = find('[data-video-quick-result]');
  const player = bindVideoResult(ctx, result);
  const planTask = find('[data-video-quick-plan-task]');
  const report = message => { find('[data-video-quick-status]').textContent = message; };
  let handoffMessage = '';
  const reportHandoff = message => {
    handoffMessage = message;
    report(message);
  };
  const model = () => models.find(entry => entry.id === fields.modelId.value);
  const limits = () => videoLimits(model(), 'frame', capability);
  const verificationRuns = new Map();
  const uncertainVideos = new Map();
  let workflow, shownRun, shownVideo, busy = false;

  bindFrameModelAdditions(ctx, fields.modelId, settings => {
    ({models, capability, available, planner} = settings);
    refresh();
  }, () => busy);
  const media = bindVideoQuickMedia(ctx, root, assets, recentIds, { change: refresh, report, locked: () => busy });
  const draft = () => ({ frameKey: media.frame()?.key, modelId: fields.modelId.value, notes: fields.notes.value.trim(),
    ...readVideoSettings(fields) });
  const current = input => {
    const signature = JSON.stringify(input);
    return workflow?.signature === signature ? workflow : verificationRuns.get(signature);
  };
  const videoPayload = (input, asset) => videoTaskInput({ ...input, capabilityId: frameVideoCapabilityId,
    prompt: editor.value.trim(), asset });
  const videoCost = capability?.cost ?? 0;
  const planCost = planner?.cost ?? 0;

  function showVideo(task) {
    if (!task || task === shownVideo) return;
    shownVideo = task;
    return player.show(task);
  }

  function refresh() {
    const bounds = limits();
    updateVideoSettings(root, fields, bounds);
    editor.maxLength = bounds.promptMax;

    const input = draft();
    if (input.frameKey) handoffMessage = '';
    const run = current(input);
    if (run !== shownRun) {
      shownRun = run;
      editor.value = run?.script ?? '';
    }
    const hasScript = typeof run?.script === 'string';
    const frame = media.frame();
    const uncertainVideo = hasScript && frame?.id && uncertainVideos.get(JSON.stringify(videoPayload(input, frame)));
    const videoTask = uncertainVideo || run?.video?.task;
    const review = outcomeUnknown(run?.plan) ? '脚本' : uncertainVideo ? '视频' : '';
    const planPending = pending(run?.plan);
    const videoPending = pending(videoTask);
    const completed = videoTask?.state === 'succeeded';
    const phase = videoTask ? 3 : hasScript ? 2 : run?.plan || (busy && run) ? 1 : 0;
    updateVideoProgress(root, phase);
    find('[data-video-quick-preview]').hidden = hasScript;
    find('[data-video-quick-script]').hidden = !hasScript || videoPending || completed;
    planTask.hidden = !run?.plan;
    planTask.innerHTML = run?.plan ? taskLink(run.plan, '查看脚本任务') : '';
    result.hidden = !videoTask;
    void showVideo(videoTask);
    editor.readOnly = busy || videoPending;
    submit.textContent = review ? review + '结果待核实' : completed ? '视频任务已完成' : videoPending ? '查看生成进度' : hasScript ?
      (videoTask?.state === 'failed' && !outcomeUnknown(videoTask) ? '重试生成视频' : '确认脚本并生成') : planPending ? '查看脚本进度' : '生成脚本';
    const balance = wallet.available;
    find('[data-video-quick-cost]').textContent = '可用 ' + balance + ' 积分 · ' +
      (hasScript || planPending ? '视频 ' + videoCost : '脚本 ' + planCost + ' + 视频 ' + videoCost) + ' 积分';
    const waiting = planPending || videoPending;
    let issue = review ? review + '结果待核实。可查看原任务，或修改输入后另行提交。' : '';
    if (!waiting && !completed && !review) {
      if (!input.frameKey) issue = handoffMessage || '请添加商品图并确认首帧。';
      else if (!available) issue = '当前工作区未配置图片转视频服务。';
      else if (!hasScript && !planner?.available) issue = '生成脚本需要工作区启用文本模型。';
      else if (hasScript && (!editor.value.trim() || editor.value.trim().length > bounds.promptMax)) issue = '成片脚本须填写 1–' + bounds.promptMax + ' 字。';
      else if (balance < videoCost + (hasScript ? 0 : planCost)) issue = '可用积分不足。';
    }
    submit.disabled = busy || completed || Boolean(issue);
    if (!busy) report(issue);
    form.dispatchEvent(new Event('video-settings-change'));
  }

  function start(payload, idempotencyKey) {
    return submitStudioTask(ctx, { ...payload, idempotencyKey });
  }

  async function prepare(run, input) {
    report('正在根据文字说明编排脚本…');
    run.plan ??= await start(scriptInput(input, limits().promptMax), run.planKey);
    planTask.innerHTML = taskLink(run.plan, '查看脚本任务');
    planTask.hidden = false;
    run.plan = await waitForModelTask(ctx, run.plan, 45000);
    if (pending(run.plan)) return '脚本仍在生成，可继续查看同一任务。';
    if (outcomeUnknown(run.plan)) {
      verificationRuns.set(run.signature, run);
      return '';
    }
    const text = run.plan.state === 'succeeded' && run.plan.result?.text?.trim();
    if (!text) {
      run.plan = undefined;
      run.planKey = uid();
      return '脚本未返回可用内容，请查看任务记录。';
    }
    run.script = editor.value = text;
    return '脚本已生成，可以编辑后确认。';
  }

  async function makeVideo(run, input, frame) {
    report('正在提交或读取视频任务…');
    if (!pending(run.video?.task)) {
      const asset = await media.uploadFrame(frame);
      const payload = videoPayload(input, asset);
      const data = JSON.stringify(payload);
      if (uncertainVideos.has(data)) return '';
      if (run.video?.data !== data || run.video?.task) run.video = { data, key: uid() };
      run.video.task = await start(payload, run.video.key);
    }
    refresh();
    run.video.task = await waitForModelTask(ctx, run.video.task, 45000);
    if (!ctx.active()) return '';
    if (outcomeUnknown(run.video.task)) {
      uncertainVideos.set(run.video.data, run.video.task);
      verificationRuns.set(run.signature, run);
    }
    await showVideo(run.video.task);
    return pending(run.video.task) ? '视频仍在生成，可继续查看同一任务。' : '';
  }

  bindVideoSkillCalls(ctx,root,wallet,() => {
    const input = draft();
    return media.skillDraft(current(input)?.script ?? fields.notes.value, input.ratio);
  },() => busy,refresh);
  form.addEventListener('input', refresh);
  form.addEventListener('change', refresh);
  editor.addEventListener('input', () => {
    const run = current(draft());
    if (run) run.script = editor.value;
    refresh();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!ctx.active() || busy || submit.disabled) return;
    const input = draft();
    const frame = media.frame();
    workflow = current(input) ?? { signature: JSON.stringify(input), planKey: uid() };
    const run = workflow;
    const hadScript = typeof run.script === 'string';
    let message = '';
    busy = true;
    controls.inert = fields.modelId.inert = true;
    form.setAttribute('aria-busy', 'true');
    refresh();
    try {
      message = hadScript ? await makeVideo(run, input, frame) : await prepare(run, input);
      if (ctx.active()) wallet.available = (await ctx.api('/v1/credits/wallet')).available;
    } catch (error) { message = describeError(error); }
    finally {
      if (ctx.active()) {
        busy = false;
        controls.inert = fields.modelId.inert = false;
        form.removeAttribute('aria-busy');
        refresh();
        if (message) report(message);
        if (!hadScript && run.script) editor.focus();
      }
    }
  });
  refresh();
  if (ctx.args.length > 2) {
    const [, , source, id] = ctx.args;
    if (ctx.args.length !== 4 || source !== 'asset' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
      reportHandoff('首帧链接无效，请从当前工作区选择商品图。');
      return;
    }
    reportHandoff('正在载入商品首帧…');
    if (await media.useFirstFrame(id.toLowerCase(), reportHandoff)) {
      if (!fields.notes.value.trim()) fields.notes.value = videoTemplates[0][2];
      refresh();
    }
  }
}
