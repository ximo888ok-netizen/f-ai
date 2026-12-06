const base = '/v1/admin/workspace';
const modelPath = id => '/v1/merchant/connections/model/' + encodeURIComponent(id);

export const auditActions = {
  'model.created': '添加企业模型',
  'model.credentials-rotated': '轮换企业模型凭据',
  'knowledge-base.created': '创建知识库',
  'knowledge-base.updated': '修改知识库',
  'knowledge-base.deleted': '删除知识库',
  'knowledge-document.created': '新建知识文档',
  'knowledge-document.updated': '更新知识文档',
  'knowledge-document.deleted': '删除知识文档',
  'knowledge-grant.created': '授予知识库访问权限',
  'knowledge-grant.revoked': '撤销知识库访问权限',
  'library-entry.created': '创建专家或技能条目',
  'library-entry.updated': '更新专家或技能条目',
  'library-entry.deleted': '删除专家或技能条目',
  'library-entry.state-changed': '调整专家或技能启用状态',
  'credits.reallocated': '分配或收回积分',
  'credits.limit-changed': '调整成员任务额度',
  'invitation.created': '创建邀请',
  'invitation.accepted': '接受邀请',
  'invitation.revoked': '撤销邀请',
  'invitation.renewed': '续期邀请',
  'member.role-changed': '调整成员角色',
  'member.state-changed': '调整成员状态',
  'connection.checked': '检查连接',
  'connection.state-changed': '调整连接状态',
  'feature.policy-changed': '更新企业功能设置',
  'platform.feature-availability': '平台功能状态变更',
  'project.created': '创建项目',
  'project.updated': '更新项目',
  'project.access-granted': '授予项目访问权限',
  'project.access-revoked': '撤销项目访问权限',
  'feedback.replied': '回复成员反馈',
  'draft-review.submitted': '提交商品草稿审核',
  'draft-review.approved': '通过商品草稿审核',
  'draft-review.returned': '退回商品草稿'
};

async function models(ctx) {
  const { items } = await ctx.api('/v1/merchant/connections');
  return items.filter(item => item.kind === 'model');
}

export async function workspaceData(ctx, tab) {
  const native = { native: true, owner: ctx.workspace.role === 'owner', accountId: ctx.account.id };
  if (tab === 'overview') {
    const [summary, history, channels] = await Promise.all([
      ctx.api(base + '/overview'),
      ctx.api('/v1/merchant/audit-events?limit=30'),
      models(ctx)
    ]);
    return {
      ...native, trend: summary.trend,
      totals: { ...summary.totals, models: channels.filter(model => model.enabled).length },
      audit: history.items.map(event => ({
        at: event.occurredAt, actor: event.actorName,
        message: auditActions[event.action] ?? event.action
      }))
    };
  }
  if (tab === 'models') {
    const [channels, directory] = await Promise.all([models(ctx), ctx.api('/v1/models')]);
    const visible = new Map(directory.items.map(model => [model.id, model.capabilities]));
    return { ...native, models: channels.map(model => ({ ...model, visibleCapabilities: visible.get(model.id) ?? [] })) };
  }
  if (tab === 'credits') {
    const [users, { items: ledger }, wallet] = await Promise.all([
      ctx.all(base + '/members'), ctx.api(base + '/ledger?limit=30'), ctx.api('/v1/credits/wallet')
    ]);
    return { ...native, users, ledger, wallet };
  }
  return { ...native, users: await ctx.all(base + '/members') };
}

export async function workspaceAction(ctx, action, values, operationId) {
  const id = encodeURIComponent(values.id ?? '');
  switch (action) {
    case 'invite': {
      const result = await ctx.api('/v1/invitations', { method: 'POST', body: values });
      const url = new URL('/', location.origin);
      url.hash = 'team/' + result.token;
      return { invitation: { url: url.href, expiresAt: result.expiresAt }, message: '已生成一次性邀请链接。' };
    }
    case 'member-role':
      await ctx.api('/v1/members/' + id, { method: 'PATCH', body: { role: values.role } });
      return '成员角色已更新。';
    case 'user-status':
      await ctx.api('/v1/members/' + id + '/state', {
        method: 'PATCH', body: { state: values.enabled ? 'active' : 'suspended' }
      });
      return values.enabled ? '成员已恢复。' : '成员已停用。';
    case 'adjust': {
      const { userId, delta, reason } = values;
      await ctx.api(base + '/credits/adjust', { method: 'POST', body: { userId, delta, reason, operationId } });
      return '积分和流水已更新。';
    }
    case 'member-limit':
      await ctx.api('/v1/credits/members/' + id + '/limit', { method: 'PUT', body: { limit: values.limit, expectedLimit: values.expectedLimit } });
      return '任务额度已更新。';
    case 'model-status':
      await ctx.api(modelPath(values.id), {
        method: 'PUT', body: { enabled: values.enabled, revision: values.revision }
      });
      return values.enabled ? '模型已启用。' : '模型已停用。';
    case 'model-test': {
      const result = await ctx.api(modelPath(values.id) + '/check', { method: 'POST' });
      return result.checkState === 'reachable' ? '模型连通性检查通过。' : '模型连通性检查失败，请检查部署配置。';
    }
    case 'health': {
      const [ready, database] = await Promise.all([
        ctx.api('/ready', { auth: false }), ctx.api('/v1/workspace/database')
      ]);
      if (ready.status !== 'ready' || database.state !== 'ready') throw Error('工作区数据库尚未就绪。');
      return database.mode === 'dedicated' ? '服务和独立工作区数据库均已就绪。' : '服务和共享数据库均已就绪。';
    }
    default:
      throw Error('当前工作台服务不支持该管理操作。');
  }
}
