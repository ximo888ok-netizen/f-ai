import { agentImageOptions, agentJobLabel, canRetryAgentImages } from './live-agent-actions.js';
import { assetPreview } from './live-asset-preview.js';
import { downloadFile } from './live-files.js';
import { readImageJob } from './image-generation/jobs.js';
import { describeError } from './studio-errors.js';
import { field, h, input, link, modelLabel, path, select, textarea } from './live-ui.js';

const titles = { generate_image: '生成商品图', create_listing_draft: '新建商品草稿', resize_image: '调整图片尺寸', remember: '保存记忆' };
const labels = { generate_image: '生成', create_listing_draft: '保存草稿', resize_image: '保存图片', remember: '记住' };
const button = (key, label, disabled = false) => '<button type="button" class="' + (key === 'confirm' ? 'primary' : 'plain') +
  '" data-tool-action="' + key + '"' + (disabled ? ' disabled' : '') + '>' + h(label) + '</button>';
const modelsKey = ctx => 'fai.image.model.v1:' + ctx.account?.id + ':' + ctx.workspace?.id;
const sessions = new WeakMap();

function preferredModel(ctx, models) {
  let saved;
  try { saved = localStorage.getItem(modelsKey(ctx)); } catch { /* The view works without storage. */ }
  return models.find(model => model.id === saved)?.id ?? models.find(model => model.preferred)?.id ?? models[0]?.id ?? '';
}

function imageFields(view, card) {
  const { options, optionsError, prompt, modelId, busy } = view;
  const { count, platform, imageType, size } = card.args;
  const quote = options?.capability ? ' · 预计 ' + (count * options.capability.cost) + ' 积分' : '';
  const balance = options?.wallet ? ' · 可用 ' + options.wallet.available + ' 积分' : '';
  const details = '<p>' + h(count + ' 张 · ' + imageType + ' · ' + platform + ' · ' + size.replace('x', ' × ') + quote + balance) + '</p>';
  const insufficient = options?.capability && options.wallet.available < count * options.capability.cost;
  const model = options?.models.find(item => item.id === modelId);
  const limited = /^qwen-image-3\.0(?:-pro)?$/iu.test(model?.model ?? '') && (card.references?.length ?? 0) > 3;
  const status = optionsError || (!options ? '正在读取生图模型和积分…' : !options.capability?.available || !options.models.length ?
    '当前没有可用的生图模型。' : insufficient ? '可用积分不足。' : limited ? '此模型最多接受 3 张参考图，请减少参考图或选择其他模型。' : '');
  return {
    markup: details + '<div class="agent-tool-references"></div>' +
      field('提示词', textarea('agent-image-prompt', 'maxlength="1200" required data-tool-prompt' + (busy ? ' disabled' : ''), prompt)) +
      field('生图模型', select('agent-image-model', options?.models.map(item => [item.id, modelLabel(item)]) ?? [], modelId,
        'data-tool-model' + (!options?.models.length || busy ? ' disabled' : ''))) +
      (status ? '<p role="status">' + h(status) + (insufficient ? ' ' + link('查看积分与额度', 'account') : '') + '</p>' : '') +
      (optionsError ? button('load', '重试读取', busy) : ''),
    disabled: Boolean(busy || status || !model || !prompt.trim()),
  };
}

function simpleFields(card, view) {
  if (card.name === 'create_listing_draft') {
    const title = card.status === 'pending' ? field('草稿标题', input('agent-draft-title',
      'maxlength="200" required data-tool-draft-title value="' + h(view.title) + '"' + (view.busy ? ' disabled' : ''))) :
      '<p>草稿标题 · ' + h(card.args.title) + '</p>';
    const choice=card.status==='pending'?field('保存到',select('agent-target-draft',[['','新建商品草稿'],...(view.drafts ?? []).map(d=>[d.id,d.title])],view.targetId ?? '','data-draft-target')):'';
    return choice + (view.targetId?'':title) + (view.draftError?'<p role="status">'+h(view.draftError)+'</p>':'') + '<p>主图 · ' + h(card.image.ref + ' ' + card.image.name) +
      (card.product ? ' · SKU ' + h(card.product.sku) : '') + '</p>';
  }
  if (card.name === 'resize_image') return '<p>' + h(card.image.ref + ' ' + card.image.name + ' · ' + card.args.width + ' × ' + card.args.height + ' PNG') + '</p>';
  return '<p>' + h((card.args.scope === 'enterprise' ? '企业记忆' : '个人记忆') + ' · ' + card.args.content) + '</p>';
}

function progress(card) {
  return '<div class="agent-tool-grid">' + card.jobs.map((job, index) => {
    const picture = job.picture;
    const task = job.taskId ? link('查看任务', 'tasks/' + path(job.taskId)) : '';
    return '<article class="agent-tool-result"><h4>' + h(picture ? picture.ref + ' · ' + picture.name : job.recipe.label) +
      '</h4><p role="status">' + h(agentJobLabel(job)) + '</p>' +
      (picture || job.external ? '<div class="agent-tool-preview" data-tool-preview="' + index + '"></div>' : '') +
      '<div class="live-row" data-tool-result="' + index + '">' + task +
      (picture ? link('查看成品', 'assets/' + path(picture.id)) + button('download', '下载') + button('draft', '用作草稿主图') +
        button('reference', '以此为参考再生成') : job.external ? button('archive','重试保存为素材') : '') + '</div></article>';
  }).join('') + '</div>';
}

export function mountAgentToolCard(container, { ctx, tools, card, change, onResult, onUse, onDraft }) {
  const views = sessions.get(ctx) ?? new Map();
  sessions.set(ctx, views);
  const view = views.get(card.id) ?? { prompt: card.args.prompt ?? '', title: card.args.title ?? '', previews: new Map() };
  views.set(card.id, view);
  const root = container.appendChild(document.createElement('section'));
  root.className = 'agent-tool-card';
  const generate = card.name === 'generate_image';
  const active = () => root.isConnected && ctx.active?.() !== false;
  view.draw = draw;
  view.card = card;
  view.change = change;
  view.onResult = onResult;
  view.schedule = schedule;

  async function save(patch) {
    const current = view.card;
    const next = { ...current, ...patch };
    await view.change(next);
    Object.assign(current, next);
    if(patch.status==='pending' && patch.target===null){view.targetId='';void loadDrafts();}
    if (view.card !== current) Object.assign(view.card, next);
    view.draw();
  }

  async function report() {
    const current = view.card;
    if (!current.outcome || current.reported || !view.onResult || (generate && canRetryAgentImages(current)) || ctx.active?.() === false) return;
    await view.onResult(current.outcome, current);
    await save({ reported: true });
  }

  async function run(work) {
    if (view.busy) return;
    view.busy = true;
    view.error = '';
    view.draw();
    try {
      await work();
      await report();
    } catch (error) {
      if (ctx.active?.() !== false) view.error = describeError(error);
    } finally {
      view.busy = false;
      view.draw();
      if (view.card.status === 'running') view.schedule();
    }
  }

  async function loadDrafts(){
    try{view.drafts=await ctx.all('/v1/studio/pinduoduo-drafts');view.draftError='';}
    catch(error){view.draftError='已有草稿读取失败。'+describeError(error);}
    view.draw();
  }

  function loadOptions() {
    if (view.loading || view.options) return;
    view.loading = agentImageOptions(ctx).then(options => {
      view.options = options;
      view.modelId = preferredModel(ctx, options.models);
      view.optionsError = '';
    }).catch(error => { view.optionsError = describeError(error); }).finally(() => {
      view.loading = null;
      view.draw();
    });
  }

  function preview(parent, picture) {
    let node = view.previews.get(picture.id);
    if (!node) {
      node = document.createElement('div');
      view.previews.set(picture.id, node);
      parent.append(node);
      void assetPreview(ctx, node)(picture.id, picture.name);
      return;
    }
    parent.append(node);
  }

  function externalPreview(parent, job) {
    const key = 'task:' + job.taskId;
    const cached = view.previews.get(key);
    if (cached) { parent.append(cached); return; }
    const node = parent.appendChild(document.createElement('div'));
    view.previews.set(key, node);
    node.textContent = '正在读取图片…';
    void readImageJob(ctx, job.taskId).then(task => {
      if (task.result?.type !== 'image') throw new Error('图片预览不可用');
      const location = new URL(task.result.url);
      if (location.protocol !== 'https:' || location.username || location.password) throw new Error('图片预览不可用');
      const image = document.createElement('img');
      image.alt = job.recipe.label;
      image.className = 'live-source-photo';
      image.referrerPolicy = 'no-referrer';
      image.addEventListener('error', () => { node.textContent = '图片预览不可用'; }, { once: true });
      image.src = location.href;
      node.replaceChildren(image);
    }).catch(() => { node.textContent = '图片预览不可用'; });
  }

  function draw() {
    if (!active()) return;
    const current = view.card;
    const state = current.status;
    const editable = generate && state === 'pending';
    const image = editable ? imageFields(view, current) : null;
    const result = current.outcome;
    const retry = generate ? canRetryAgentImages(current) : state === 'retry';
    const titleMissing = current.name === 'create_listing_draft' && state === 'pending' && !view.targetId && !view.title.trim();
    const controls = state === 'pending' || retry ? '<div class="live-row">' +
      button('confirm', retry ? (generate ? '重试失败或未确认的图片' : '重试') : labels[current.name],
        view.busy || image?.disabled || titleMissing) +
      (state === 'pending' ? button('cancel', '取消', view.busy) : '') + '</div>' : '';
    const waiting = state === 'running' && !current.jobs ? (view.busy ? '正在保存…' :
      '正在恢复保存…') : '';
    const status = view.error || current.error || waiting;
    root.innerHTML = '<h3>' + h(titles[current.name]) + '</h3>' +
      (image?.markup ?? (current.jobs ? progress(current) : state === 'pending' || retry ? simpleFields(current, view) : '')) +
      (status ? '<p role="status">' + h(status) + '</p>' : '') +
      (state === 'cancelled' ? '<p>已取消</p>' : '') +
      (result?.text ? '<p>' + h(result.text) + (state === 'completed' && result.undo ? ' · ' + button('undo', '撤销', view.busy) : '') + '</p>' : '') +
      (result?.items?.length ? '<div class="live-row">' + result.items.map(item => link(item.title, item.route)).join('') + '</div>' : '') +
      (view.error && result && !current.reported ? button('report', '重试保存结果', view.busy) : '') + controls;
    if(current.name==='resize_image' || current.name==='create_listing_draft'){
      const confirm=root.querySelector('[data-tool-action="confirm"]');
      if(confirm)confirm.dataset.prompt=current.name==='resize_image'?'开始出图':'保存草稿';
    }
    const references = root.querySelector('.agent-tool-references');
    if (references) {
      for (const picture of current.references) {
        const figure = references.appendChild(document.createElement('figure'));
        preview(figure, picture);
        const caption = figure.appendChild(document.createElement('figcaption'));
        caption.textContent = picture.ref + ' · ' + picture.name;
      }
    }
    for (const marker of root.querySelectorAll('[data-tool-preview]')) {
      const job = current.jobs[Number(marker.dataset.toolPreview)];
      if (job.picture) preview(marker, job.picture);
      else externalPreview(marker, job);
    }
  }

  root.addEventListener('input', event => {
    const confirm = root.querySelector('[data-tool-action="confirm"]');
    if (event.target.matches('[data-tool-prompt]')) {
      view.prompt = event.target.value;
      confirm.disabled = imageFields(view, view.card).disabled;
    }
    if (event.target.matches('[data-tool-draft-title]')) {
      view.title = event.target.value;
      confirm.disabled = !view.title.trim();
    }
  });
  root.addEventListener('change', event => {
    if(event.target.matches('[data-draft-target]')){view.targetId=event.target.value;draw();return;}
    if (!event.target.matches('[data-tool-model]')) return;
    view.modelId = event.target.value;
    try { localStorage.setItem(modelsKey(ctx), view.modelId); } catch { /* The selected model is still used. */ }
    draw();
  });
  root.addEventListener('click', event => {
    const action = event.target.closest('[data-tool-action]');
    if (!action || action.disabled) return;
    const current = view.card;
    const result = action.closest('[data-tool-result]');
    const picture = result && current.jobs[Number(result.dataset.toolResult)].picture;
    switch (action.dataset.toolAction) {
      case 'confirm': void run(() => tools.confirm(current, { save, prompt: view.prompt, modelId: view.modelId, title: view.title, target:view.drafts?.find(d=>d.id===view.targetId) })); break;
      case 'archive': if(result)void run(()=>tools.archive(current,Number(result.dataset.toolResult),save));break;
      case 'cancel': void run(() => save({ status: 'cancelled' })); break;
      case 'undo': void run(() => tools.undo(current, save)); break;
      case 'report': void run(async () => {}); break;
      case 'load': loadOptions(); break;
      case 'draft': if (picture) onDraft?.(picture); break;
      case 'reference': if (picture) onUse?.(picture); break;
      case 'download': if (picture) void downloadFile(ctx, '/v1/assets/' + path(picture.id) + '/content', picture.name +
        (current.jobs[Number(result.dataset.toolResult)].mediaType === 'image/jpeg' ? '.jpg' : '.png'))
        .catch(error => { view.error = describeError(error); view.draw(); }); break;
      default: break;
    }
  });

  let timer;
  function schedule(delay = 1800) {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void restore(), delay);
  }

  async function restore() {
    if (!active()) return;
    if (!root.firstElementChild) draw();
    if (!view.busy) {
      if (view.card.status === 'running' && generate) await run(() => tools.advance(view.card, save));
      else if (view.card.status === 'running' && !generate) await run(() => tools.resume(view.card, save));
      else if (view.card.outcome && !view.card.reported && !view.error && !(generate && canRetryAgentImages(view.card))) await run(async () => {});
    }
    if (active() && (view.card.status === 'running' || view.busy)) {
      schedule();
    }
  }
  draw();
  if(card.name==='create_listing_draft' && card.status==='pending' && !view.drafts)void loadDrafts();
  if (generate && card.status === 'pending' && !view.optionsError) loadOptions();
  schedule(0);
  return root;
}
