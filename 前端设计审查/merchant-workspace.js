import { workspaceAction, workspaceData } from './admin-workspace.js';
import { openAdminDialog } from './admin-forms.js';
import { overviewView } from './admin-layout.js';
import { creditsView, memberLimitsView, modelsView } from './admin-views.js';
import { action, retryKey } from './live-ui.js';
import { sectionTitle } from './merchant-ui.js';

function show(ctx, title, body, refresh = true) {
  ctx.html(sectionTitle(title, ctx.workspace.name, refresh ? action('重新读取', 'workspace-refresh') : '') +
    '<div class="admin-shell">' + body + '</div>');
  ctx.click('workspace-refresh', () => ctx.reload());
}

export async function overviewPage(ctx) {
  const data = await workspaceData(ctx, 'overview');
  if (!ctx.active()) return;
  show(ctx, '工作区总览', overviewView(data), false);
  ctx.click('admin-action', () => ctx.reload());
}

export async function creditsPage(ctx) {
  const data = await workspaceData(ctx, 'credits');
  if (!ctx.active()) return;
  show(ctx, '积分与额度', creditsView(data) + memberLimitsView(data));
  ctx.click('admin-action', (action, button) => {
    const operationId = retryKey();
    openAdminDialog(ctx, action, button.dataset.id, data, async values => {
      const message = await workspaceAction(ctx, action, values, operationId(values));
      ctx.complete(message);
    });
  });
}

export async function modelsPage(ctx) {
  const data = await workspaceData(ctx, 'models');
  if (!ctx.active()) return;
  function draw() {
    show(ctx, '模型管理', modelsView(data, {kind:ctx.state.modelKind ?? ''}));
    const filter = document.querySelector('#merchantContent [data-filter=kind]');
    filter.onchange = () => {
      ctx.state.modelKind = filter.value;
      draw();
      document.querySelector('#merchantContent [data-filter=kind]').focus();
    };
    ctx.click('admin-action', async (action, button) => {
      const model = data.models.find(model => model.id === button.dataset.id);
      const message = await workspaceAction(ctx, action, {id:model.id, enabled:!model.enabled, revision:model.revision});
      ctx.complete(message);
    });
  }
  draw();
}
