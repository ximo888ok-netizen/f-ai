import { deskSections } from './studio-sections.js';
import { bindProductionGuide } from './production-guide.js';
import { customerPage } from './live-customer.js';
import { operationsPage } from './live-operations.js';
import { copyReviewPage } from './live-copy-review.js';
import { onboarding, bindOnboarding } from './live-onboarding.js';
import { date, generationModeTabs, h, heading, item, link, list, notice, panel, path } from './live-ui.js';
import { cardTitle } from './live-task-fields.js';
import { capabilityLinks } from './live-catalog.js';
import { bindImageGeneration, imageGenerationForm } from './image-generation/index.js';
import { mainImageCapabilityId } from './image-generation/options.js';
import { agentImagePlannerId } from './image-generation/agent.js';
import { assetPreview } from './live-asset-preview.js';
import { mountDisplay } from './live-spatial.js';
import { storyboards } from './live-storyboards.js';
import { videoPromptPage } from './live-video-prompt.js';
import { videoQuickPage } from './live-video-quick.js';
import { videoDirectorPage } from './live-video-director.js';
import { productVideoPage } from './live-product-video.js';
import { mediaSkillButton } from './media-skill-call.js';

const taskStates = { queued:'排队中', running:'执行中', succeeded:'已完成', failed:'失败', cancelled:'已取消' };
const videoModes = [
  ['workbench', 'desk/video', '商品视频工作台'],
  ['prompt', 'desk/video/prompt', '提示词成片'],
  ['quick', 'desk/video/quick', '智能快创'],
  ['director', 'desk/video/director', '智能导演'],
];

function recentDrafts(drafts) {
  if (!drafts.length) {
    return panel('商品草稿', '<div class="live-resume"><div class="live-resume-copy">' +
      notice('还没有保存的商品草稿。') + link('新建商品草稿', 'drafts/new') +
      '</div><div class="live-draft-photo" data-empty-display aria-hidden="true"></div></div>');
  }
  const [latest, ...others] = drafts;
  return panel('继续编辑', '<div class="live-resume"><div class="live-resume-copy"><h3>' + h(latest.title) + '</h3>' +
    notice('商品草稿 · ' + date(latest.updatedAt)) + link('继续编辑这份草稿', 'drafts/' + path(latest.id)) +
    '</div><div class="live-draft-photo" data-draft-photo></div></div>' +
    (others.length ? '<details class="live-fold"><summary>其他最近草稿（' + others.length + '）</summary>' +
      others.map(d => item(d.title, date(d.updatedAt), link('继续编辑', 'drafts/' + path(d.id)))).join('') + '</details>' : ''));
}

function videoDesk(ctx, plugin, wallet, render, planning, tasks) {
  const [mode, route] = videoModes.find(([id]) => id === ctx.args[1]) ?? videoModes[0];
  const tabs = generationModeTabs('视频生成模式', videoModes, mode);
  const showWorkflow = mode !== 'workbench' && !(mode === 'director' && ctx.args[2]);
  const embedded = { ...ctx, html: body => {
    const modes = showWorkflow ? '<div class="video-mode-actions">' + tabs + mediaSkillButton('video') +
      '<a hidden data-video-skill-receipt>查看技能任务</a></div>' : tabs;
    render('<div class="live-video-generation">' + modes +
      '<div class="live-video-workflow">' + body + '</div></div>');
    if (showWorkflow) bindProductionGuide(document.querySelector('#main'));
  } };
  if (mode === 'workbench') {
    const localOnly=ctx.args[2]==='local';
    return productVideoPage(embedded,localOnly?ctx.args[3]:ctx.args[2],{planner:planning,localOnly});
  }
  if (mode === 'director') {
    const id = ctx.args[2];
    if (!id) return videoDirectorPage(embedded, plugin, wallet, planning, tasks, route + '/storyboards');
    return storyboards(embedded, id === 'storyboards' ? undefined : id,
      '<div class="live-row">' + link('返回智能导演', route) + '</div>', route);
  }
  if (mode === 'prompt') return videoPromptPage(embedded, plugin, wallet, planning, tasks, taskStates);
  return videoQuickPage(embedded, plugin, wallet, planning, tasks);
}

export async function dashboard(ctx) {
  const current = Object.hasOwn(deskSections, ctx.args[0]) ? ctx.args[0] : 'image';
  const section = deskSections[current];
  const operations = current === 'operations';
  const generation = current === 'image' || current === 'video';
  const [wallet, catalog, tasks, messages, drafts, settings, imageDirectory] = await Promise.all([
    ctx.api('/v1/credits/wallet'), ctx.api('/v1/plugins'), current === 'image' ? null : ctx.api('/v1/tasks?limit=30'),
    generation ? null : ctx.api('/v1/notifications?limit=1'),
    operations ? ctx.api('/v1/studio/pinduoduo-drafts?limit=3') : null,
    operations ? ctx.api('/v1/settings') : null,
    current === 'image' ? ctx.api('/v1/models?capabilityId=' + mainImageCapabilityId) : null,
  ]);
  if (!ctx.active()) return;
  const plugin = catalog.items.find(entry => entry.id === current);
  const planning = catalog.models.capabilities.find(entry => entry.id === agentImagePlannerId);
  const stage = content => '<div class="live-desk-stage">' + content + '</div>';
  const render = content => ctx.html(stage(heading(section.label) + content));
  if (current === 'video') return videoDesk(ctx, plugin, wallet, render, planning, tasks.items);
  const toolGroup = plugin && {...plugin,capabilities:plugin.capabilities.filter(c =>
    !c.id.startsWith('image.skill-') && c.id !== 'copywriting.generate' && !(current==='customer-service' && c.endpoint))};
  const tools = toolGroup?.capabilities.length ? '<div class="live-catalog-grid">' + capabilityLinks(toolGroup, ctx).join('') + '</div>'
    : '';
  if (current === 'image') {
    const mainImage = plugin?.capabilities.find(entry => entry.id === mainImageCapabilityId);
    const mode = ['advanced', 'agent'].includes(ctx.args[1]) ? ctx.args[1] : 'quick';
    render(imageGenerationForm(wallet, mainImage, mode, planning, imageDirectory.items) +
      '<details class="live-fold"><summary>更多图片工具</summary><div class="live-row">' +
      link('图片处理', 'media/images') + link('PSD 分层设计', 'psd') + '</div>' + tools + '</details>');
    bindImageGeneration(ctx, mainImage, wallet, planning, imageDirectory.items);
    bindProductionGuide(document.querySelector('#main'));
    return;
  }
  const scene = { 'customer-service': customerPage, operations: operationsPage, copywriting: copyReviewPage }[current];
  const capabilityNames = new Map([...catalog.items, catalog.models].flatMap(entry =>
    entry.capabilities.map(c => [c.id, cardTitle(c)])));
  const recent = tasks.items.filter(task => task.pluginId === current).slice(0, 5);
  const links = (section.links ?? []).map(([label, route]) => link(label, route)).join('');
  const extra = links || tools ? '<details class="live-fold desk-extra"><summary>更多' + h(section.label) + '工具</summary>' +
    (links ? '<div class="live-row">' + links + '</div>' : '') + tools + '</details>' : '';
  const lower = '<div class="live-desk-lower"><div>' + (operations ? recentDrafts(drafts.items) : '') +
    panel('近期' + section.label + '任务', list(recent, t => '<div class="live-task-line"><div><strong>' +
      h(capabilityNames.get(t.capabilityId) ?? t.capabilityId) + '</strong>' +
      '<p class="live-muted"><span class="task-state-dot" data-state="' + h(t.state) + '">' +
      h(taskStates[t.state] ?? t.state) + '</span> · ' + h(date(t.createdAt)) + '</p></div>' +
      link('查看任务', 'tasks/' + path(t.id)) + '</div>', tasks.items.length === 30
        ? '最近 30 个工作区任务中没有此插件的记录。' : '此插件暂无任务。')) + '</div>' +
    '<div class="live-desk-tools"><div class="live-account-strip">' + link('可用 ' + wallet.available + ' 积分 · 预占 ' + wallet.reserved, 'account') +
    link('消息 · ' + messages.unread + ' 条未读', 'inbox') + '</div>' +
    (operations ? onboarding(settings.preferences) : '') + '</div></div>';
  await scene({ ...ctx, args: ctx.args.slice(1), html: body => ctx.html(stage(body + extra) + lower) });
  if (!ctx.active()) return;
  if (!operations) return;
  bindOnboarding(ctx);

  if (!drafts.items.length) {
    mountDisplay(document.querySelector('[data-empty-display]'), ctx.signal);
    return;
  }
  const holder = document.querySelector('[data-draft-photo]');
  try {
    const draft = await ctx.api('/v1/studio/pinduoduo-drafts/' + path(drafts.items[0].id));
    const image = draft.images.find(i => i.role === 'main');
    if (ctx.active() && image) {
      await assetPreview(ctx, holder)(image.assetId, draft.title + '主图');
      mountDisplay(holder, ctx.signal);
    }
  } catch { /* The draft link stays available if its optional thumbnail cannot be read. */ }
}
