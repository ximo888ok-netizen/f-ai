// Navigation metadata only. Authorization and availability are decided by the workspace APIs.
const entries=[];
function register(ownership,managementRoute,managementDescription,rows){
  for(const [route,label,pluginId=null,capabilityId=null] of rows){
    entries.push(Object.freeze({id:route,route,label,ownership,managementRoute,managementDescription,pluginId,capabilityId}));
  }
}
register('personal',null,'内容由当前账号查看。',[
  ['library','AI资产'],['assets','工作区素材'],['inbox','我的消息'],['copy-drafts','我的文案草稿'],
  ['settings','个人偏好'],['resources/memory/personal','个人记忆'],['resources/web','联网检索'],
  ['drafts/quality','草稿质量检查'],['roi','收益测算'],['image-plans','历史商品组图方案'],
  ['media','素材加工'],['media/images','图片处理'],['media/video','视频导出'],['media/storyboards','我的分镜'],['psd','分层设计']
]);
register('personal',null,'由成员本人设置。工作区管理权限不会读取成员的私人内容。',[
  ['settings/general','通用设置'],['settings/profile','个人主页'],['settings/appearance','外观设置'],
  ['settings/shortcuts','快捷键'],['settings/personalization','个性化'],['settings/memory','记忆与进化'],
  ['settings/agent','智能体设置'],['settings/devices','设备连接'],['settings/conversation','对话流'],
  ['settings/data','个人数据管理'],['settings/security','个人智能体安全']
]);
register('personal','credits','成员查看自己的套餐和明细。后台核对企业流水和成员额度。',[['settings/credits','套餐与积分']]);
register('workspace-config','models','后台管理企业模型接入；成员单独设置辅助任务模型。',[['settings/models','模型设置']]);
register('workspace-config','connections','后台配置接入与授权，成员使用获准的工作区工具。',[
  ['settings/assistant','助理接入'],['settings/apps','应用管理']
]);
register('shared-business','knowledge','成员向获授权的知识库导入，后台维护知识库和使用权限。',[['settings/import','数据导入']]);
register('personal',null,'操作文档和版本信息在用户端提供。',[['settings/about','关于']]);
register('submitted','feedback','只有成员主动共享的意见反馈可由企业回复。',[['settings/help','获取帮助']]);
register('workspace-config','features','管理功能组策略与试用范围；具体操作依当前账号授权。',[
  ['home','工作台'],['desk','生产工作台'],['create','创作台'],['manager','工作区功能状态'],
  ['desk/image','快速生图','image','image.main-image'],['desk/image/advanced','高级生图','image','image.main-image'],
  ['desk/image/agent','Agent 生图','image'],['desk/video','商品视频工作台','video'],['desk/video/prompt','提示词成片','video'],['desk/video/quick','智能快创','video','video.from-image'],
  ['desk/video/director','智能导演','video'],['desk/operations','运营工作台','operations'],
  ['desk/copywriting','电商文案','copywriting'],['desk/customer-service','客服工作台','customer-service'],
  ['create/image','图片创作','image'],['create/video','视频创作','video'],['create/copywriting','文案创作','copywriting'],
  ['create/customer-service','客服工具','customer-service'],['create/operations','运营工具','operations'],['create/models','模型工具','models']
]);
register('workspace-config','models','管理模型接入。输入、会话与产出留在成员账号。',[
  ['chat','新建任务'],['chat/new','新建对话'],['models','模型对话','models','model.chat'],['models/voice','语音问答','models','model.voice-turn'],
  ['capabilities/skills/image','商品图片技能','image'],['capabilities/skills/video','商品视频技能','video']
]);
register('workspace-config','library','维护企业专家、专家团与技能定义。',[
  ['capabilities','能力中心'],['capabilities/skills','技能目录'],['skills','运行技能'],['library/experts','专家与专家团']
]);
register('workspace-config','connections','检查企业接入配置；个人文件仅由所属成员操作。',[
  ['capabilities/connections','连接器'],['cloud-assets','个人网盘备份']
]);
register('personal','activity','后台可查看允许汇总的任务与用量元数据。',[['tasks','我的任务记录']]);
register('personal','activity','分镜草稿和素材留在成员账号。后台可核对关联任务与用量。',[
  ['desk/video/workbench','商品视频分镜','video'],
]);
register('personal',null,'浏览行业灵感与商品创作示例。',[['inspirations','灵感']]);
register('personal','schedules','后台查询企业计划与失败派发，成员在前台编辑自己的计划。',[['schedules','我的定时任务']]);
register('submitted','feedback','仅主动共享给企业的反馈可由管理员查看与回复。',[['settings/feedback','共享反馈']]);
register('submitted','draft-reviews','只审核主动送审时固定的文字与 SKU 快照。',[['drafts','我的商品草稿与送审']]);
register('submitted','rights','仅案件参与者和授权管理员处理对应通知。',[['rights','权利通知']]);
register('shared-business','knowledge','管理企业知识库、文本和成员访问授权。',[
  ['resources','知识库'],['data','知识库旧入口'],['resources/manage','知识库管理']
]);
register('shared-business',null,'企业记忆在工作台内按权限维护，使用独立的记忆记录。',[['resources/memory/enterprise','企业记忆']]);
register('personal',null,'从旧素材入口打开所属账号的素材列表。',[['data/files','工作区素材旧入口']]);
register('shared-business','shops','维护店铺档案；平台授权和连接状态单独核对。',[['shops','店铺档案']]);
register('shared-business','commerce','查询和登记当前企业经营台账。',[['commerce','运营台账'],['desk/operations/books','经营台账']]);
register('shared-business','products','维护当前企业商品资料、分类和导入导出。',[
  ['products','商品档案'],['products/categories','商品分类'],['products/transfers','导入与导出']
]);
register('shared-business','projects','管理企业项目及成员授权。',[['projects','我的项目']]);
register('workspace-config','members','后台发出企业邀请，成员在自己的工作台接受。',[['team','接受企业邀请']]);
register('personal','credits','后台管理额度与企业流水；个人账号偏好由本人维护。',[['account','积分与额度']]);
register('shared-business','customer','处理已授权店铺的接待与话术。',[['customer','客服接待','customer-service'],['customer/replies','快捷话术','customer-service']]);
register('shared-business','feishu','处理获授权渠道的收信、回复及投递记录。',[['feishu','飞书消息']]);
register('workspace-config','copy-review','维护当前企业的平台文案规则。',[['copy-review','文案校验']]);

export const studioFeatureDirectory=Object.freeze(entries);
const byRoute=new Map(entries.map(entry=>[entry.route,entry]));
export function findStudioFeature(fragment){
  let route=String(fragment??'').replace(/^#/, '').split('?')[0].replace(/\/+$/,'');
  while(route){
    if(byRoute.has(route))return byRoute.get(route);
    const slash=route.lastIndexOf('/');
    if(slash<0)break;
    route=route.slice(0,slash);
  }
  return null;
}
