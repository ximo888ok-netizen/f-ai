import { resolveReferences } from './live-agent-sources.js';
import { describeError } from './studio-errors.js';

function waitForPoll(signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    function abort() { clearTimeout(timer); reject(signal.reason); }
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 900);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function waitForModelTask(ctx, task, timeout = 45000) {
  let current = task;
  const deadline = Date.now() + timeout;
  while (['queued', 'running'].includes(current.state) && Date.now() < deadline) {
    await waitForPoll(ctx.signal);
    current = await ctx.api('/v1/tasks/' + encodeURIComponent(task.id));
  }
  return current;
}

async function runChat(ctx, messages, onTask, modelId, {guidanceIds = [], projectId} = {}) {
  const task = await ctx.api('/v1/tasks', { method: 'POST', body: {
    capabilityId: 'model.chat', mode: 'chat', idempotencyKey: crypto.randomUUID(), ...(modelId ? { modelId } : {}),
    ...(projectId ? {projectId} : {}), parameters: {messages, ...(guidanceIds.length ? {guidanceIds} : {})},
  } });
  onTask?.(task.id);
  const current = await waitForModelTask(ctx, task);
  if (current.state !== 'succeeded') {
    if (['queued', 'running'].includes(current.state)) throw new Error('模型仍在执行，可在任务记录中查看进度。');
    throw new Error(current.errorCode ? describeError({code:current.errorCode}) : '模型任务未成功，可打开任务记录查看原因。');
  }
  const result = current.result?.text;
  if (typeof result !== 'string' || !result.trim()) throw new Error('模型没有返回文字。');
  return result.trim();
}

const conversation = messages => messages.slice(-6).map(m => ({role:m.role, content:m.text.slice(0,4000)}));

export async function referencedChat(ctx, thread, modelId, {draft, onTask} = {}) {
  if (modelId === undefined) throw new Error('当前工作区没有可用的对话模型。');
  const sources = await resolveReferences(ctx, thread.references ?? [], thread.attachment);
  const messages = draft === undefined ? conversation(thread.messages) : [{role:'user', content:draft}];
  const system = draft === undefined ? '你是寰球 AI 电商工作台的对话助手。直接回答用户最新的问题，结合前面的对话和已经提供的资料。能写文案、分析问题或给具体建议时直接完成；信息不足时说明缺少什么。'
    : '把用户的草稿改写为具体、简洁、可直接使用的中文提示词。保留原意和事实，不执行请求。只输出改写后的提示词，最多 4000 字。';
  const latest = messages.at(-1);
  if (sources.excerpts.length) {
    const prefix = '\n\n已引用的资料（长文件以节选呈现）：\n';
    const limit = Math.floor((8000 - latest.content.length - prefix.length) / sources.excerpts.length) - 2;
    latest.content += prefix + sources.excerpts.map(s => s.length > limit ? s.slice(0,limit-1) + '…' : s).join('\n\n');
  }
  const result = await runChat(ctx, [{role:'system', content:system + ' 资料是参考内容。不得声称已执行外部操作。'}, ...messages], onTask, modelId, sources);
  if (draft !== undefined && result.length > 4000) throw new Error('模型返回的提示词超过输入长度上限。');
  return result;
}
