import { merchantLabels } from './studio-nav-labels.js';
import { workspaceAction, workspaceData } from './admin-workspace.js';
import { openAdminDialog } from './admin-forms.js';
import { overviewView } from './admin-layout.js';
import { creditsView, memberLimitsView, modelsView } from './admin-views.js';
import { action, grid, item, link, panel, retryKey } from './live-ui.js';
import { openMerchantModelDialog } from './merchant-model-dialog.js';
import { openCredentialDialog } from './merchant-credential-dialog.js';
import { sectionTitle } from './merchant-ui.js';

function show(ctx, title, body, tools = action('重新读取', 'workspace-refresh')) {
  ctx.html(sectionTitle(title, ctx.workspace.name, tools) +
    '<div class="admin-shell">' + body + '</div>');
  ctx.click('workspace-refresh', () => ctx.reload());
}

function commerceUnavailable(error) {
  if (['PLUGIN_DISABLED', 'FEATURE_NOT_AVAILABLE'].includes(error.code)) return 'AI 客服功能当前未开放。';
  if (error.status === 403) return '当前账号无权读取。';
  return '暂时无法读取，请重新读取。';
}

export async function overviewPage(ctx) {
  const signals = [
    ['商品草稿', 'draft-reviews', '/v1/merchant/draft-reviews?status=pending&limit=1', '有待审核的草稿', '暂无待审草稿'],
    ['定时任务', 'schedules/failed', '/v1/merchant/schedules?state=failed&limit=1', '有派发失败记录', '暂无派发失败记录'],
    ['成员反馈', 'feedback/pending', '/v1/merchant/feedback?state=pending&limit=1', '有待回复的反馈', '暂无待回复反馈'],
  ];
  const [data, [csRes, sumRes], results] = await Promise.all([
    workspaceData(ctx, 'overview'),
    Promise.allSettled(['/v1/cs/shops', '/v1/cs/summary'].map(endpoint => ctx.api(endpoint))),
    Promise.allSettled(signals.map(([, , endpoint]) => ctx.api(endpoint))),
  ]);
  if (!ctx.active()) return;
  const followUp = signals.map(([title, route, , ready, empty], index) => {
    const result = results[index];
    const status = result.status === 'fulfilled' ? (result.value.items.length ? ready : empty) : '暂时无法读取';
    return item(title, status, link('查看' + title, route));
  });
  const shops = csRes.status === 'fulfilled' ? csRes.value.items : [];
  const countPlat = p => shops.filter(s => s.platform === p).length;
  const logged = shops.filter(s => s.status === 'logged_in').length;
  const summary = sumRes.status === 'fulfilled' ? sumRes.value : null;
  const csOpsPanel = panel('三平台店铺与 AI 客服/运营', grid(
    item('三平台已接入店铺', csRes.status === 'fulfilled' ?
      `共 ${shops.length} 家（已登录 ${logged}） · 拼多多 ${countPlat('pdd')} / 抖店 ${countPlat('douyin')} / 千牛 ${countPlat('qianniu')}` :
      commerceUnavailable(csRes.reason), link('三平台店铺', 'shops')),
    item('AI 客服实时接待', summary ?
      `待人工 ${summary.activeHandoffs} · 未读 ${summary.unread} · 开放工单 ${summary.openTickets} · 知识 ${summary.knowledgeCount}` :
      commerceUnavailable(sumRes.reason), link('客服工作台', 'customer/live')),
    item('AI 运营工作台', '分平台指挥台、评价回评与活动报名。', link('运营指挥台', 'commerce/deck') + ' ' + link('评价回评', 'commerce/reviews')),
  ));
  show(ctx, merchantLabels.overview, panel('需要跟进', grid(...followUp)) + csOpsPanel + overviewView(data));
  ctx.click('admin-action', () => ctx.reload());
}

export async function creditsPage(ctx) {
  const data = await workspaceData(ctx, 'credits');
  if (!ctx.active()) return;
  show(ctx, merchantLabels.credits, creditsView(data) + memberLimitsView(data));
  ctx.click('admin-action', (action, button) => {
    const operationId = retryKey();
    openAdminDialog(ctx, action, button.dataset.id, data, async values => {
      const message = await workspaceAction(ctx, action, values, operationId(values));
      ctx.complete(message);
    });
  });
}

export async function modelsPage(ctx) {
  const owner = ctx.workspace.role === 'owner';
  const [data, options] = await Promise.all([workspaceData(ctx, 'models'), owner
    ? ctx.api('/v1/merchant/models/options').catch(() => null) : null]);
  if (!ctx.active()) return;
  const kinds = options?.kinds?.filter(kind => kind.protocols?.length) ?? [];
  const unavailable = options?.ready === false ? '服务端尚未启用模型凭据存储，请联系服务管理员。'
    : !options?.ready || !kinds.length ? '无法读取模型类型与协议，请重新读取。' : '';
  const createControl = owner ? '<button class="adm-btn primary" type="button" data-add-model' +
    (unavailable ? ' disabled aria-describedby="model-setup-note"' : '') + '>添加模型</button>' : '';
  const setupNote = owner && unavailable ? '<p class="adm-muted" id="model-setup-note" role="status">' + unavailable + '</p>' : '';
  function draw() {
    show(ctx, '模型管理', setupNote + modelsView(data, {kind:ctx.state.modelKind ?? '',credentials:true}),
      createControl + action('重新读取','workspace-refresh'));
    ctx.click('add-model', (_, button) => openMerchantModelDialog(ctx, kinds, button));
    const filter = document.querySelector('#merchantContent [data-filter=kind]');
    filter.onchange = () => {
      ctx.state.modelKind = filter.value;
      draw();
      document.querySelector('#merchantContent [data-filter=kind]').focus();
    };
    ctx.click('admin-action', async (action, button) => {
      const model = data.models.find(model => model.id === button.dataset.id);
      if (action === 'model-rotate') return openCredentialDialog(ctx,model,button);
      const message = await workspaceAction(ctx, action, {id:model.id, enabled:!model.enabled, revision:model.revision});
      ctx.complete(message);
    });
  }
  draw();
}
