export const workbenchLabels = Object.freeze({
  home:'工作台', chat:'新建任务', library:'工具库', aiAssets:'AI资产', data:'知识库', resources:'知识库',
  capabilities:'能力中心', tasks:'任务记录', team:'成员与邀请', account:'积分与额度',
  settings:'设置', commerce:'平台运营', drafts:'平台草稿', customer:'客服工作台', manager:'工具库管理',
});

export const merchantLabels = Object.freeze({
  overview:workbenchLabels.home, workbench:workbenchLabels.library, activity:workbenchLabels.tasks,
  knowledge:workbenchLabels.data, library:workbenchLabels.capabilities, members:workbenchLabels.team,
  credits:workbenchLabels.account, commerce:workbenchLabels.commerce, customer:workbenchLabels.customer,
  features:workbenchLabels.manager,
});

export const platformNavItems = [['overview', '平台总览', 'operations'],
  ['customers', '客户目录', 'products'], ['accounts', '平台账号', 'members']];

export const preferenceLabels = Object.freeze({
  taskNotifications:'接收任务消息', memberNotifications:'接收成员变更消息',
  rememberConversations:'在当前标签页记住首页对话',
  syncAgentConversations:'将新对话同步至此账号的工作区历史，可跨标签页查看',
});
