import { merchantLabels, workbenchLabels } from './studio-nav-labels.js';
import { dividedMenu, h } from './live-ui.js';
import { formShortcut, sectionTitle } from './merchant-ui.js';
import { bindShopPane, shopPane } from './desk-shops.js';

// Each destination opens with the signed-in operator’s workspace and permissions.
export const workbenchAreas = [
  ['工作台与工具', 'features', '企业开关和试用范围', [
    ['home',workbenchLabels.home], ['desk','生产工作台'], ['library',workbenchLabels.library], ['manager',workbenchLabels.manager], ['create','创作台']]],
  ['任务与模型', 'activity', '成员用量与执行状态', [
    ['chat/new',workbenchLabels.chat], ['models','模型对话'], ['models/voice','语音模型'], ['tasks',workbenchLabels.tasks]]],
  ['计划执行', 'schedules', '查企业定时任务和派发结果', [['schedules','我的定时任务']]],
  ['图片与视频', 'models', '模型接入与可用参数', [
    ['desk/image','快速生图'], ['desk/image/advanced','高级生图'], ['desk/image/agent','Agent 生图'], ['image-plans','商品组图'],
    ['desk/image/skills','平台图片技能'], ['desk/video','提示词成片'], ['desk/video/quick','智能快创'], ['desk/video/director','智能导演'],
    ['desk/video/skills','视频制作技能'], ['media','图片处理'], ['media/storyboards','视频分镜'], ['media/video','视频导出'], ['psd','分层设计']]],
  ['内容与技能', 'library', '企业专家、专家团和技能', [
    ['capabilities',workbenchLabels.capabilities], ['capabilities/skills','技能库'], ['skills','技能运行'], ['desk/copywriting','电商文案'], ['copy-drafts','我的文案草稿']]],
  ['平台文案规范', 'copy-review', '设置规范并校验', [['copy-review','文案校验']]],
  ['知识与素材', 'knowledge', '企业知识及成员授权', [
    ['data',workbenchLabels.data], ['resources','知识库管理'], ['resources/memory/personal','个人记忆'], ['assets','我的素材']]],
  ['素材权利', 'rights', '处理企业素材通知', [['rights','素材权利通知']]],
  ['店铺与台账', 'commerce', '经营数据与台账', [
    ['shops','店铺运营'], ['commerce',workbenchLabels.commerce]]],
  ['经营测算', 'roi', '计算投放收益', [['roi','收益测算']]],
  ['商品资料', 'products', '管理商品与分类', [['products','商品档案'], ['products/categories','商品分类'],
    ['products/transfers','导入与导出']]],
  ['商品草稿交审', 'draft-reviews', '审核已提交的商品资料', [['drafts',workbenchLabels.drafts], ['drafts/quality','草稿检查']]],
  ['客服接待', 'customer', '接待与快捷话术', [['customer',workbenchLabels.customer], ['customer/replies','快捷话术']]],
  ['消息与连接', 'connections', '企业连接与服务状态', [
    ['capabilities/connections','工作台连接器'], ['cloud-assets','网盘备份'], ['inbox','我的消息']]],
  ['飞书接待', 'feishu', '查看消息与回复结果', [['feishu','飞书消息']]],
  ['成员与项目', 'projects', '项目授权与成员协作', [
    ['team',workbenchLabels.team], ['projects','我的项目']]],
  ['账号与积分', 'credits', '成员额度与积分流水', [
    ['account',workbenchLabels.account], ['settings',workbenchLabels.settings]]],
  ['成员反馈', 'feedback', '处理成员反馈', [['settings/feedback','意见反馈']]],
];

export async function workbenchPage(ctx) {
  ctx.html(sectionTitle(merchantLabels.workbench, ctx.workspace.name) +
    '<div class="merchant-directory-search"><label class="merchant-surface-search">查找工具<input type="search" placeholder="例如：视频、客服、积分" data-surface-search></label>' +
    '<button type="button" class="smallbtn" data-clear-search hidden>清除搜索</button></div>' +
    '<div class="merchant-surfaces">' + workbenchAreas.map(([name, route, action, pages]) =>
      '<section class="card live-panel" data-surface-group><div class="merchant-surface-title"><h2>' + h(name) + '</h2><a class="smallbtn" href="#' + route + '">' +
      h(action) + '</a></div><nav class="live-row" aria-label="' + h(name) + '">' +
      dividedMenu(pages.map(([id,label]) => '<a href="/#' + h(id) + '" class="plain smallbtn">' + h(label) + '</a>')) +
      '</nav></section>').join('') + '</div><p data-empty-search role="status" hidden>未找到匹配的工具。</p>');
  const root = document.querySelector('#merchantContent');
  const search = root.querySelector('[data-surface-search]');
  const reset = root.querySelector('[data-clear-search]');
  search.addEventListener('input', () => {
    const term = search.value.trim().toLocaleLowerCase();
    reset.hidden = !search.value;
    const groups = [...root.querySelectorAll('[data-surface-group]')];
    for (const group of groups) {
      const wholeGroup = group.querySelector('.merchant-surface-title').textContent.toLocaleLowerCase().includes(term);
      const links = [...group.querySelectorAll('nav a')];
      for (const link of links) link.hidden = !wholeGroup && !link.textContent.toLocaleLowerCase().includes(term);
      for (const rule of group.querySelectorAll('.menu-rule')) rule.hidden = Boolean(term);
      group.hidden = links.every(link => link.hidden);
    }
    root.querySelector('[data-empty-search]').hidden = groups.some(group => !group.hidden);
  });
  reset.onclick = () => { search.value = ''; search.dispatchEvent(new Event('input')); search.focus(); };
}

export async function shopsPage(ctx) {
  const directory = await ctx.api('/v1/desk-shops');
  if (!ctx.active()) return;
  ctx.html(sectionTitle('店铺管理', '与客服、运营工作台共用本企业的店铺档案。',ctx.workspace.role === 'owner' ? formShortcut('新建店铺','shop-add') : '') +
    '<div class="scene-desk merchant-shop-surface" data-scene-kind="operations">' + shopPane(ctx, directory, 'commerce') + '</div>');
  bindShopPane(ctx, directory);
}
