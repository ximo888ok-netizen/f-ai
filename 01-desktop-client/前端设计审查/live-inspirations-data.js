export const INSPIRATION_CATEGORIES = [
  '全部', '个人工作台', '办公协同', '内容创作', '电商运营', '数据分析', '开发工具', '知识与学习', '效率工具',
];

const ART_STYLES = {
  editorial: ['#f3f6fb', '#2563eb', '#93c5fd', 'layout'],
  commerce: ['#f4f7f5', '#0f766e', '#5eead4', 'chart'],
  studio: ['#f8f5f2', '#c2410c', '#fdba74', 'spark'],
  code: ['#f3f4f6', '#334155', '#94a3b8', 'grid'],
};

export function coverArtSvg(kind = 'editorial', subtitle = '') {
  const [bg, ink, soft] = ART_STYLES[kind] || ART_STYLES.editorial;
  return `<svg viewBox="0 0 320 180" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
    `<rect width="320" height="180" fill="${bg}"/>` +
    `<rect x="28" y="24" width="264" height="132" rx="12" fill="#ffffff" stroke="#e2e8f0" stroke-width="1.5"/>` +
    `<rect x="44" y="42" width="84" height="10" rx="5" fill="${ink}" fill-opacity=".85"/>` +
    `<rect x="44" y="60" width="144" height="7" rx="3.5" fill="#cbd5e1"/>` +
    `<rect x="44" y="75" width="118" height="7" rx="3.5" fill="#e2e8f0"/>` +
    `<rect x="44" y="96" width="68" height="42" rx="8" fill="${soft}" fill-opacity=".38" stroke="${ink}" stroke-opacity=".22"/>` +
    `<rect x="122" y="96" width="68" height="42" rx="8" fill="#f8fafc" stroke="#cbd5e1"/>` +
    `<rect x="200" y="96" width="76" height="42" rx="8" fill="#f8fafc" stroke="#cbd5e1"/>` +
    `<circle cx="256" cy="56" r="18" fill="${soft}" fill-opacity=".42"/>` +
    `<path d="M248 56h16M256 48v16" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>` +
    (subtitle ? `<text x="52" y="121" fill="${ink}" font-size="11" font-weight="600">${subtitle}</text>` : '') +
    `</svg>`;
}

export const INSPIRATION_ITEMS = [
  {
    id: 'pdd-title-sellpoint',
    title: '爆款主图与卖点五件套拆解',
    category: '电商运营',
    art: 'commerce',
    tag: '主图结构',
    prompt: '请帮我分析目标商品的核心卖点，按「首屏痛点钩子 / 核心参数背书 / 场景对比 / 售后保障」输出 5 张高点击拼多多主图文案与视觉构图方案。',
  },
  {
    id: 'rfm-cockpit',
    title: '电商用户价值 RFM 分析驾驶舱',
    category: '数据分析',
    art: 'editorial',
    tag: 'RFM 模型',
    prompt: '请根据店铺订单复购频次、客单价和最近下单时间，构建 RFM 分层规则，并针对高价值留存与沉睡唤醒给出可执行的千牛/短信触达话术。',
  },
  {
    id: 'product-copy-deai',
    title: '商品详情页文案「去 AI 味」精修',
    category: '内容创作',
    art: 'studio',
    tag: '自然表达',
    prompt: '请把我提供的商品详情页文案改写成真实买家口吻的自然表达，删掉空洞形容词和排比套话，用具体尺寸、材质细节和日常使用场景说话。',
  },
  {
    id: 'daily-ops-inspection',
    title: '三平台店铺每日晨间巡检清单',
    category: '效率工具',
    art: 'commerce',
    tag: '日常巡检',
    prompt: '请生成一份覆盖拼多多、抖店和千牛的每日晨间巡检模板，包含待回复消息超时、差评预警、库存低于安全阈值和昨日投放 ROI 异常项。',
  },
  {
    id: 'cs-sop-playbook',
    title: '高频售后纠纷极速回复 SOP',
    category: '办公协同',
    art: 'editorial',
    tag: '售后话术',
    prompt: '请围绕「物流停滞、尺寸不合、破损补发、七天无理由」四类高频售后场景，整理一套既符合平台规则又能稳住买家情绪的阶梯回复话术。',
  },
  {
    id: 'weekly-team-sync',
    title: '跨部门周会进展与风险一页纸',
    category: '个人工作台',
    art: 'code',
    tag: '周报汇总',
    prompt: '请把本周分散的任务记录整理为「已完成关键产出 / 下周优先级 / 阻塞风险与协同人」三段式周报，控制在 3 分钟内可读完。',
  },
  {
    id: 'live-script-30s',
    title: '30 秒带货短视频分镜与口播',
    category: '内容创作',
    art: 'studio',
    tag: '分镜脚本',
    prompt: '请为日用消费品撰写一条 30 秒竖屏带货视频分镜表，明确前 3 秒留人画面、中段卖点实测景别、字幕节奏和结尾转化引导。',
  },
  {
    id: 'packaging-giftbox',
    title: '高端礼盒包装视觉企划提案',
    category: '电商运营',
    art: 'studio',
    tag: '视觉企划',
    prompt: '请策划一套适合节日送礼场景的产品礼盒包装视觉方向，涵盖材质工艺建议、主辅配色比例、开箱仪式感细节以及主图渲染拍摄提示词。',
  },
  {
    id: 'api-contract-audit',
    title: '接口契约与边界异常自检表',
    category: '开发工具',
    art: 'code',
    tag: '工程规范',
    prompt: '请针对前后端联调接口生成一份上线前检查表，核对鉴权隔离、分页边界、幂等键、错误码与日志脱敏处理。',
  },
  {
    id: 'knowledge-sop-card',
    title: '团队 SOP 与 FAQ 结构化沉淀',
    category: '知识与学习',
    art: 'editorial',
    tag: '知识沉淀',
    prompt: '请将零散聊天记录或操作流程提炼成标准知识库文档，包含适用前提、分步操作、常见错误排查与责任边界。',
  },
  {
    id: 'ad-roi-diagnose',
    title: '推广投产比波动归因与止损方案',
    category: '数据分析',
    art: 'commerce',
    tag: '投放复盘',
    prompt: '当直通车或全域推广 ROI 连续 3 天下滑时，请按「点击率 / 转化率 / 客单结构 / 竞品调价」四个维度排查原因并给出今日调价止损动作。',
  },
  {
    id: 'morning-focus-plan',
    title: '个人今日三件大事时间块规划',
    category: '个人工作台',
    art: 'code',
    tag: '时间块',
    prompt: '请根据我待处理的任务清单排出今日上午、下午的专注时间块，明确 3 个必须交付的结果以及每个时段对应的输入材料。',
  },
];
