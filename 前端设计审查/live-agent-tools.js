import { date, path, uid } from './live-ui.js';
import { cardTitle } from './live-task-fields.js';
import { describeError } from './studio-errors.js';
import { imageTypes, mainImageCapabilityId, platforms, quickRecipes, sizePresets } from './image-generation/options.js';
import { deliverImageJob, imageTaskPending, newImageJob, readImageJob, submitImageJob } from './image-generation/jobs.js';

const drafts = '/v1/studio/pinduoduo-drafts';
const taskStates = { queued: '排队中', running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已取消' };
const contains = (value, search) => String(value ?? '').toLowerCase().includes(search.toLowerCase());
const productMatches = (products, query) => products.filter(p => [p.name, p.sku, p.description].some(field => contains(field, query)));

export async function findProducts(ctx, query) {
  const products = await ctx.all('/v1/studio/products');
  const matches = productMatches(products, query);
  const items = matches.slice(0, 5).map(p => ({
    title: p.name, detail: p.sku, route: 'products/edit/' + encodeURIComponent(p.id),
    product: { name: p.name, sku: p.sku, description: p.description ?? '' },
  }));
  const text = query ? '找到 ' + matches.length + ' 个与「' + query + '」相关的商品。' : '当前工作区有 ' + matches.length + ' 个商品。';
  return { text: text + (matches.length > 5 ? '先列出前 5 个。' : ''), items,
    footer: { title: '在商品列表中查看全部', route: query ? 'products/search/' + path(query) : 'products' } };
}

export async function recentDrafts(ctx) {
  const { items } = await ctx.api(drafts + '?limit=5');
  return { text: items.length ? '最近编辑的商品草稿如下。' : '当前账号还没有商品草稿。可以告诉我想创建哪款商品的草稿。',
    items: items.map(d => ({ title: d.title, detail: date(d.updatedAt), route: 'drafts/' + encodeURIComponent(d.id) })) };
}

export async function recentTasks(ctx, state) {
  const [data, catalog] = await Promise.all([
    ctx.api('/v1/tasks?limit=5' + (Object.hasOwn(taskStates, state) ? '&state=' + state : '')), ctx.api('/v1/plugins'),
  ]);
  const names = new Map([...catalog.items, catalog.models].flatMap(plugin => plugin.capabilities.map(c => [c.id, cardTitle(c)])));
  return { text: data.items.length ? '这是最近' + (taskStates[state] ?? '') + '的 ' + data.items.length + ' 个任务。' : '当前没有符合条件的任务。',
    items: data.items.map(t => ({ title: names.get(t.capabilityId) ?? t.capabilityId,
      detail: (taskStates[t.state] ?? t.state) + ' · ' + date(t.updatedAt), route: 'tasks/' + encodeURIComponent(t.id) })) };
}

export async function findImages(ctx, query = '') {
  const assets = await ctx.all('/v1/assets' + (query ? '?query=' + path(query) : ''));
  return assets.filter(a => !a.rightsRestricted && ['image/jpeg', 'image/png'].includes(a.mediaType) && contains(a.name, query))
    .slice(0, 6).map(a => ({ id: a.id, name: a.name }));
}

export async function saveDraft(ctx, draft) {
  const body = { revision: 0, title: draft.title, images: [{ role: 'main', assetId: draft.image.id }] };
  if (draft.product) Object.assign(body, { sku: draft.product.sku, description: draft.product.description });
  const saved = await ctx.api(drafts + '/' + encodeURIComponent(draft.id), { method: 'PUT', body });
  return { text: '草稿已保存到当前工作区。', items: [{ title: saved.title, detail: '继续编辑商品草稿', route: 'drafts/' + encodeURIComponent(saved.id) }] };
}

export async function renderCover(ctx, job) {
  const batch = await ctx.api('/v1/media/images/batches', { method: 'POST', body: { id: job.id, items: [{
    key: '商品主图', assetIds: [job.image.id], width: job.width, height: job.height, fit: 'cover', format: 'png',
  }] } });
  const output = batch.items[0];
  if (output?.state !== 'succeeded' || !output.assetId) throw new Error('图片处理未成功，请检查素材后重试。');
  return { id: output.assetId, name: job.width + ' × ' + job.height + ' 主图' };
}

const text = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });
const integer = (minimum, maximum, defaultValue) => ({
  type: 'integer', minimum, maximum, ...(defaultValue === undefined ? {} : { default: defaultValue }),
});
const choice = (values, defaultValue) => ({
  type: 'string', enum: values, ...(defaultValue === undefined ? {} : { default: defaultValue }),
});
const imageRef = { ...text(10), pattern: '^图[1-9][0-9]*$' };
const productRef = { ...text(12), pattern: '^商品[1-9][0-9]*$' };
const referenceImages = { type: 'array', items: imageRef, maxItems: 12, uniqueItems: true, default: [] };
const definition = (name, description, properties = {}, required = []) => ({
  name, description, parameters: { type: 'object', properties, required, additionalProperties: false },
});

export const agentTools = [
  definition('search_products', '按商品名称、SKU 或描述检索。返回可以继续引用的商品编号。', { query: text(160, 0), limit: integer(1, 20, 5) }, ['query']),
  definition('list_tasks', '列出最近的制作任务，可筛选状态。', { state: choice(Object.keys(taskStates)) }),
  definition('list_drafts', '列出最近编辑的拼多多商品草稿。'),
  definition('get_balance', '查询可用积分和预占积分。'),
  definition('search_knowledge', '在有权访问的知识库检索片段。', { query: text(160) }, ['query']),
  definition('search_assets', '按名称查找 PNG 或 JPEG 素材，返回对话中的图片编号。', { query: text(160, 0) }, ['query']),
  definition('open_page', '准备打开工作区页面。page 使用页面名称或已登记的路由。可将商品查询词带到商品清单。', { page: text(80), query: text(160, 0) }, ['page']),
  definition('generate_image', '提出生成电商商品图的方案，需用户确认。使用已经编号的参考图。', {
    prompt: text(1200), imageType: choice(imageTypes, '营销图'), platform: choice(platforms, '通用/其他'),
    size: choice(sizePresets.filter(([value]) => value !== 'custom').map(([value]) => value), '1024x1024'),
    count: integer(1, 4, 1), referenceImages,
  }, ['prompt']),
  definition('create_listing_draft', '提出新建带主图的拼多多商品草稿，需用户确认。productRef 可填写商品检索返回的编号。', {
    title: text(200), image: imageRef, productRef,
  }, ['title', 'image']),
  definition('resize_image', '提出居中裁切图片到指定宽高并保存为 PNG，需用户确认。', {
    image: imageRef, width: integer(32, 1920), height: integer(32, 1920),
  }, ['image', 'width', 'height']),
  definition('remember', '提出保存用户明确提出的长期偏好，需用户确认。企业记忆需要企业工作区管理员。', {
    content: text(500), scope: choice(['personal', 'enterprise'], 'personal'),
  }, ['content']),
];
const toolsByName = new Map(agentTools.map(tool => [tool.name, tool]));
const writeNames = new Set(['generate_image', 'create_listing_draft', 'resize_image', 'remember']);

function validate(value, schema, key) {
  const fail = () => { throw new Error('工具参数无效：' + key + '。'); };
  if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length > schema.maxItems || (schema.uniqueItems && new Set(value).size !== value.length)) return fail();
    return value.map(item => validate(item, schema.items, key));
  }
  if (schema.type === 'integer') {
    return Number.isInteger(value) && value >= schema.minimum && value <= schema.maximum ? value : fail();
  }
  if (typeof value !== 'string') return fail();
  const cleaned = value.trim();
  if ((schema.minLength > 0 && !cleaned) || value.length > (schema.maxLength ?? 200) ||
    (schema.enum && !schema.enum.includes(value)) || (schema.pattern && !new RegExp(schema.pattern, 'u').test(value))) return fail();
  return cleaned;
}

export function parseAgentTool(call) {
  const tool = toolsByName.get(call.name);
  if (!tool) throw new Error('未登记的工具。');
  if (typeof call.arguments !== 'string' || call.arguments.length > 8000) throw new Error('工具参数格式无效。');
  let raw;
  try { raw = JSON.parse(call.arguments); }
  catch { throw new Error('工具参数格式无效。'); }
  const { properties, required } = tool.parameters;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
    Object.keys(raw).some(key => !Object.hasOwn(properties, key)) || required.some(key => !Object.hasOwn(raw, key))) {
    throw new Error('工具参数缺失或包含未知字段。');
  }
  const args = {};
  for (const [key, schema] of Object.entries(properties)) {
    if (Object.hasOwn(raw, key)) args[key] = validate(raw[key], schema, key);
    else if (schema.default !== undefined) args[key] = Array.isArray(schema.default) ? [...schema.default] : schema.default;
  }
  return args;
}

export function registerAgentImage(thread, image, source = '素材库') {
  if (!image?.id) return null;
  const pictures = thread.pictures ??= [];
  const prior = pictures.find(picture => picture.id === image.id);
  if (prior) return prior;
  const next = Math.max(0, ...pictures.map(picture => Number(picture.ref?.slice(1)) || 0)) + 1;
  const picture = { ref: '图' + next, id: image.id, name: String(image.name || '图片').slice(0, 200), source };
  pictures.push(picture);
  return picture;
}

function safeText(value, maxLength) {
  return String(value ?? '')
    .replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s「」<>"'，。]+/giu, '[链接]')
    .replace(/\b(?:Bearer\s+[\w.-]+|(?:sk|rk|pk)-[\w-]{8,}|(?:token|api[_-]?key|secret)\s*[=:]\s*[\w.-]+)\b/giu, '[凭证]')
    .slice(0, maxLength);
}

export const agentToolError = error => safeText(describeError({ code: error.code, message: error.message }), 240);

export function agentImageContext(thread) {
  const lines = (thread.pictures ?? []).map(picture => picture.ref + ' ' + safeText(picture.name, 100).replace(/\s+/gu, ' ') +
    '（' + safeText(picture.source, 16).replace(/\s+/gu, ' ') + '）');
  const shown = [];
  let size = 0;
  for (const line of lines.reverse()) {
    if (size + line.length > 3800) break;
    shown.push(line);
    size += line.length + 1;
  }
  return shown.length ? '对话中的图片：\n' + shown.reverse().join('\n') : '';
}

function pictureByRef(thread, ref) {
  const picture = thread.pictures?.find(entry => entry.ref === ref);
  if (!picture) throw new Error('对话中没有「' + ref + '」。请先引用图片或查找素材。');
  return picture;
}

const pictureData = picture => ({ ref: picture.ref, name: safeText(picture.name, 130) });
const routeItem = (title, detail, route) => ({ title, detail, route });
const productSearchRoute = query => query ? 'products/search/' + path(query) : 'products';

function readResult(data, extras = {}) {
  let model = JSON.stringify(data);
  if (model.length > 6000 && Array.isArray(data.items)) {
    const items = [...data.items];
    while (model.length > 6000 && items.length) {
      items.pop();
      model = JSON.stringify({ ...data, items, truncated: true });
    }
  }
  if (model.length > 6000) model = JSON.stringify({ error: '工具结果超出长度限制。' });
  return { kind: 'read', model, ...extras };
}

async function searchProducts(ctx, thread, { query, limit }) {
  const matches = productMatches(await ctx.all('/v1/studio/products'), query);
  const products = thread.products ??= [];
  const items = matches.slice(0, limit).map(product => {
    let entry = products.find(saved => saved.id === product.id);
    if (!entry) {
      const next = Math.max(0, ...products.map(saved => Number(saved.ref?.slice(2)) || 0)) + 1;
      entry = { id: product.id, ref: '商品' + next, name: safeText(product.name, 130), sku: safeText(product.sku, 70) };
      products.push(entry);
    }
    return { product, entry };
  });
  return readResult({
    total: matches.length,
    items: items.map(({ product, entry }) => ({
      ref: entry.ref, name: safeText(product.name, 130), sku: safeText(product.sku, 70), description: safeText(product.description, 140),
    })),
  }, {
    items: items.map(({ product, entry }) => routeItem(entry.ref + ' · ' + product.name, product.sku, 'products/edit/' + path(product.id))),
    footer: routeItem('在商品列表中查看全部', '', productSearchRoute(query)),
    products: items.map(({ entry }) => entry),
  });
}

async function readTool(ctx, thread, name, args) {
  if (name === 'search_products') return searchProducts(ctx, thread, args);
  if (name === 'list_tasks' || name === 'list_drafts') {
    const { text: summary, items } = name === 'list_tasks' ? await recentTasks(ctx, args.state) : await recentDrafts(ctx);
    return readResult({ summary, items: items.map(item => ({ title: safeText(item.title, 160), detail: safeText(item.detail, 120) })) }, { items });
  }
  if (name === 'get_balance') {
    const { available, reserved } = await ctx.api('/v1/credits/wallet');
    return readResult({ available, reserved }, { items: [routeItem('查看积分流水', '', 'account')] });
  }
  if (name === 'search_knowledge') {
    const base = thread.knowledgeBaseId ?? thread.knowledgeBase?.id;
    const { items } = await ctx.api('/v1/knowledge/search', { method: 'POST', body: { query: args.query, ...(base ? { baseIds: [base] } : {}) } });
    return readResult({ items: items.slice(0, 5).map(row => ({
      name: safeText(row.name, 120), base: safeText(row.baseName, 120), snippet: safeText(row.snippet, 750),
    })) }, { items: items.slice(0, 5).map(row => routeItem(row.name, row.baseName + ' · ' + row.snippet.slice(0, 350),
      'resources/' + path(row.baseId) + '/' + path(row.documentId))) });
  }
  if (name === 'search_assets') {
    const pictures = (await findImages(ctx, args.query)).map(image => registerAgentImage(thread, image, '素材库'));
    return readResult({ items: pictures.map(pictureData) }, {
      pictures, items: pictures.map(picture => routeItem(picture.ref + ' · ' + picture.name, '', 'assets/' + path(picture.id))),
    });
  }
  const navigation = Object.entries(ctx.navigation ?? {}).find(([label, route]) => label === args.page || route === args.page);
  if (!navigation || !/^[a-z][a-z0-9-]*(?:\/[a-z0-9-]+)*$/u.test(navigation[1]) || /^admin(?:\/|$)/u.test(navigation[1])) {
    throw new Error('未找到可打开的工作区页面。');
  }
  const [label, route] = navigation;
  const navigateTo = route === 'products' ? productSearchRoute(args.query) : route;
  return readResult({ page: safeText(label, 80), scheduled: true }, {
    navigateTo, items: [routeItem(label, '', navigateTo)],
  });
}

async function writeCard(ctx, thread, call, args) {
  const card = { id: uid(), callId: call.id, name: call.name, args, status: 'pending' };
  if (call.name === 'generate_image') card.references = args.referenceImages.map(ref => pictureByRef(thread, ref));
  if (call.name === 'remember' && args.scope === 'enterprise' && (!ctx.enterprise || !ctx.manager)) {
    throw new Error('企业记忆需要企业工作区的所有者或管理员。');
  }
  if (call.name === 'create_listing_draft' || call.name === 'resize_image') card.image = pictureByRef(thread, args.image);
  if (call.name === 'create_listing_draft' && args.productRef) {
    const saved = thread.products?.find(product => product.ref === args.productRef);
    const product = saved && (await ctx.all('/v1/studio/products')).find(item => item.id === saved.id);
    if (!product) throw new Error('未找到「' + args.productRef + '」。请重新查询商品。');
    card.product = { name: product.name, sku: product.sku, description: product.description ?? '' };
  }
  return card;
}

export async function agentImageOptions(ctx) {
  const [catalog, wallet, models] = await Promise.all([
    ctx.api('/v1/plugins'), ctx.api('/v1/credits/wallet'), ctx.api('/v1/models?capabilityId=' + mainImageCapabilityId),
  ]);
  const capability = catalog.items.find(plugin => plugin.id === 'image')?.capabilities.find(value => value.id === mainImageCapabilityId);
  return { capability, wallet, models: models.items };
}

function prepareImageJobs(card, prompt, modelId) {
  const notes = validate(prompt ?? card.args.prompt, toolsByName.get('generate_image').parameters.properties.prompt, 'prompt');
  const { count, size, imageType, platform } = card.args;
  const recipes = quickRecipes({ size, imageType, platform, quantity: count, notes, modelId,
    region: '中国', language: '简体中文', style: '智能风格', price: 'no', quality: '0' }, false, card.references.length > 0);
  return { prompt: notes, modelId, jobs: recipes.map(newImageJob) };
}

export const agentJobLabel = ({ state, error, width, height, picture }) => error ?? ({
  queued: '排队中', running: '生成中', preparing: '正在校准成品尺寸…', cancelled: '已取消', failed: '生成失败',
  succeeded: picture && width && height ? '已生成 · ' + width + ' × ' + height : '已生成',
})[state] ?? '等待提交';

function imageOutcome(card) {
  const pictures = card.jobs.flatMap(job => job.picture ? [job.picture] : []);
  const external = card.jobs.filter(job => job.external).length;
  const generated = pictures.length + external;
  return readResult({ status: 'completed', generated: pictures.map(pictureData), external, requested: card.jobs.length }, {
    text: generated ? '已生成 ' + generated + ' 张' + (pictures.length ? '：' + pictures.map(picture => picture.ref + ' ' + picture.name).join('、') : '') +
      (external ? '。外链图 ' + external + ' 张，可在卡片中查看。' : '')
      : '未生成可预览的图片。请查看卡片中的任务状态。',
    pictures,
  });
}

async function advanceImageJobs(ctx, thread, card, { save, submit = false }) {
  for (const [index, prior] of card.jobs.entries()) {
    if (ctx.active?.() === false) return;
    if (['succeeded', 'failed', 'cancelled'].includes(prior.state) || (!prior.taskId && !submit)) continue;
    const job = { ...prior };
    let task;
    try {
      task = job.taskId ? await readImageJob(ctx, job.taskId) : await submitImageJob(ctx, job, card.references.map(picture => picture.id), 'chat');
    } catch (error) {
      if (ctx.active?.() === false) return;
      job.error = (job.taskId ? '暂时无法读取进度。' : '提交未确认。') + describeError(error);
    }
    if (task) {
      if (ctx.active?.() === false) return;
      job.taskId = task.id;
      job.state = task.state === 'succeeded' ? 'preparing' : task.state;
      delete job.error;
      if (task.state === 'succeeded') {
        if (!prior.taskId) {
          const jobs = [...card.jobs];
          jobs[index] = { ...job };
          await save({ jobs });
        }
        if (ctx.active?.() === false) return;
        const output = await deliverImageJob(ctx, job, task);
        if (ctx.active?.() === false) return;
        job.state = 'succeeded';
        if (output.assetId) {
          job.picture = registerAgentImage(thread, { id: output.assetId, name: job.recipe.label }, '生成');
          job.mediaType = output.resizeError ? task.result.mediaType : 'image/png';
          if (output.width) Object.assign(job, { width: output.width, height: output.height });
          if (output.resizeError) job.error = '原图已生成，尺寸校准未完成。' + describeError(output.resizeError);
        } else if (output.url) {
          job.external = true;
          job.error = '已生成外链图，实际尺寸由模型决定。';
        } else {
          job.error = '未返回可保存的成品图片。请查看任务。';
        }
      } else if (task.state === 'failed' && task.errorCode) {
        job.error = '生成失败 · ' + describeError({ code: task.errorCode, message: task.errorCode });
      }
    }
    if (job.taskId !== prior.taskId || job.state !== prior.state || job.error !== prior.error) {
      const jobs = [...card.jobs];
      jobs[index] = job;
      await save({ jobs });
    }
  }
  if (card.jobs.some(job => imageTaskPending(job.state) || job.state === 'preparing')) return;
  if (card.jobs.some(job => !job.taskId)) {
    await save({ status: 'retry' });
    return;
  }
  await save({ status: 'completed', outcome: imageOutcome(card) });
}

async function completeWrite(ctx, thread, card) {
  if (card.name === 'create_listing_draft') {
    const { text: summary, items } = await saveDraft(ctx, { id: card.id, title: card.args.title, image: card.image, product: card.product });
    return readResult({ status: 'saved', title: safeText(card.args.title, 200) }, { text: summary, items });
  }
  if (card.name === 'resize_image') {
    const asset = await renderCover(ctx, { id: card.id, image: card.image, width: card.args.width, height: card.args.height });
    const picture = registerAgentImage(thread, asset, '裁图');
    return readResult({ status: 'saved', image: pictureData(picture) }, {
      text: '图片已保存：' + picture.ref + ' ' + picture.name, pictures: [picture],
      items: [routeItem(picture.ref + ' · ' + picture.name, '查看成品', 'assets/' + path(picture.id))],
    });
  }
  if (card.args.scope === 'enterprise' && (!ctx.enterprise || !ctx.manager)) throw new Error('企业记忆需要企业工作区的所有者或管理员。');
  const memory = await ctx.api('/v1/memory', { method: 'POST', body: card.args });
  return readResult({ status: 'saved', scope: card.args.scope }, {
    text: '已记住', ...(card.args.scope === 'personal' ? { undo: { id: memory.id } } : {}),
  });
}

async function saveWrite(ctx, thread, card, save) {
  let outcome;
  try { outcome = await completeWrite(ctx, thread, card); }
  catch (error) {
    if (ctx.active?.() === false) return;
    await save({ status: card.name === 'remember' ? 'failed' : 'retry', error: describeError(error) });
    return;
  }
  await save({ status: 'completed', outcome });
}

export function createAgentTools(ctx, thread) {
  return {
    definitions: agentTools,
    async perform(call) {
      const args = parseAgentTool(call);
      if (!writeNames.has(call.name)) return readTool(ctx, thread, call.name, args);
      const card = await writeCard(ctx, thread, call, args);
      return { kind: 'write', card, model: JSON.stringify({ status: 'awaiting_confirmation' }) };
    },
    async confirm(card, { save, prompt, modelId, title }) {
      if (!['pending', 'retry'].includes(card.status)) return;
      if (card.name === 'generate_image') {
        const initial = card.status === 'pending' ? prepareImageJobs(card, prompt, modelId) : {};
        await save({ status: 'running', ...initial });
        await advanceImageJobs(ctx, thread, card, { save, submit: true });
        return;
      }
      const changes = { status: 'running', error: null };
      if (card.name === 'create_listing_draft' && card.status === 'pending') {
        const schema = toolsByName.get(card.name).parameters.properties.title;
        changes.args = { ...card.args, title: validate(title ?? card.args.title, schema, 'title') };
      }
      await save(changes);
      await saveWrite(ctx, thread, card, save);
    },
    async advance(card, save) {
      if (card.name === 'generate_image' && card.status === 'running') await advanceImageJobs(ctx, thread, card, { save });
    },
    async resume(card, save) {
      if (card.status === 'running' && ['create_listing_draft', 'resize_image'].includes(card.name)) await saveWrite(ctx, thread, card, save);
    },
    async undo(card, save) {
      if (card.status !== 'completed' || !card.outcome?.undo) return;
      try { await ctx.api('/v1/memory/' + path(card.outcome.undo.id), { method: 'DELETE' }); }
      catch (error) { if (error.code !== 'NOT_FOUND') throw error; }
      await save({ status: 'undone', outcome: readResult({ status: 'undone' }, { text: '已撤销这条记忆。' }), reported: false });
    },
  };
}
