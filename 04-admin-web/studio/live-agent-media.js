import { imageTypes, platforms, sizePresets } from './image-generation/options.js';
import { videoInputs, videoTemplates } from './live-video-prompt-options.js';

const kinds = ['image', 'video'];
const noun = { image: '图片', video: '视频' };
const labelList = { type: 'array', minItems: 3, maxItems: 3, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 36 } };
const directionList = { ...labelList, items: { type: 'string', minLength: 1, maxLength: 320 } };

export const mediaChoiceTool = {
  name: 'suggest_media_directions',
  description: '当用户想创作图片或视频时，基于当前主体、参考素材和对话，提出三个不同又可执行的创作方向供其点选。界面自动添加自定义选项。',
  parameters: { type: 'object', properties: { kind: { type: 'string', enum: kinds }, labels: labelList, directions: directionList },
    required: ['kind', 'labels', 'directions'], additionalProperties: false },
};

export function mediaRequestKind(raw) {
  const text = raw.trim();
  if (text === '做方形主图' || /(?:不要|不用|别|取消|停止|不想|不是要|无需)\s*(?:再|帮我)?\s*(?:生成|做|制作|画|拍|生图|生视频)/u.test(text)) return null;
  if (/^(?:(?:请|麻烦|帮我|给我)\s*)*(?:查看|检查|分析|解释|评价|识别|回放|播放|下载|查找|打开|裁剪|裁切|查询)/u.test(text)) return null;
  if (/(?:怎么|如何|为什么|报错|失败原因|教程|接口|多少钱|扣多少|能否商用)|(?:写|改写|优化|润色|翻译|提取|写一段).{0,12}(?:提示词|文案|脚本)|(?:生成|制作|写).{0,20}(?:的提示词|的文案|的脚本|视频脚本|图片提示词|视频提示词)/u.test(text)) return null;
  const make = /生成|制作|做成|做|画出|画|绘制|拍一|拍个|来一|来个|创作|设计|出一|出个|想要|想来|整一|create|generate|draw|make/iu;
  const target = text.match(make);
  const tail = target ? text.slice(target.index) : text;
  const video = /视频|短片|宣传片|广告片|短剧|动画|video|clip/iu;
  const picture = /图片|图像|主图|配图|场景图|海报|插画|漫画|照片|封面|图标|头像|壁纸|张.{0,12}图|image|picture|poster|illustration/iu;
  if (/图生视频|文生视频|生视频|^视频生成$/u.test(text) || (target && video.test(tail))) return 'video';
  if (/生图|文生图|图生图|^图片生成$/u.test(text) || (target && (picture.test(tail) || /^(?:画|绘制)|^(?:生成|做|来|出)(?:一|几|两|[1-4])?张/u.test(tail)))) return 'image';
  return null;
}

export function mediaPlanInstruction(kind) {
  return '用户要生成' + noun[kind] + '。结合最新请求和已提供的上下文，提供三个有明显区别的可选方向。' +
    'labels 用简短中文命名，directions 分别给出具体构图或镜头、主体与风格，保留用户明确要求。' +
    '不要声称已生成素材，不添加未经提供的商品事实、模型名称或服务承诺。只返回 suggest_media_directions 工具调用；' +
    '无法调用工具时只返回 JSON 对象，包含 kind、labels 和 directions。两个数组均为三项，自定义项由界面添加。';
}

function templateOptions(kind, brief) {
  const product = /商品|产品|主图|货品|卖点|店铺|电商|详情页|广告|带货/u.test(brief);
  if (kind === 'video' && product) return videoTemplates.map(([label,, direction]) => ({ label, direction }));
  const options = kind === 'video' ? [
    ['镜头叙事', '用环境全景开场，通过两个连贯动作展开内容，最后回到主体。'],
    ['动作特写', '以近景跟随主体的动作，用细节变化串起短片。'],
    ['氛围短片', '从环境和光线切入，以舒缓运镜表现情绪，最后定格在主体上。'],
  ] : product ? [
    ['白底主图', '用干净的浅色背景和柔光正面呈现商品，保留真实外观。'],
    ['真实使用场景', '把商品放入与用途相符的生活场景，以自然光突出使用方式。'],
    ['材质细节', '用近景表现商品的纹理、结构和边缘，不添加未提供的卖点。'],
  ] : [
    ['自然写实', '以自然光和清晰构图突出主体，画面接近真实摄影。'],
    ['叙事插画', '用插画表现主体及环境，通过动作与色彩讲述一个瞬间。'],
    ['氛围海报', '通过留白、光影和画面层次突出主体，形成海报构图。'],
  ];
  return options.map(([label,direction]) => ({label,direction}));
}

export function validMediaOptions(args, kind) {
  if (!args || args.kind !== kind || !kinds.includes(kind)) return null;
  const arrays = [args.labels, args.directions];
  if (!arrays.every((list, n) => Array.isArray(list) && list.length === 3 &&
    list.every(s => typeof s === 'string' && s.trim() && s.length <= (n ? 320 : 36)) &&
    new Set(list.map(s => s.trim())).size === 3)) return null;
  return args.labels.map((label, index) => ({label: label.trim(), direction: args.directions[index].trim()}));
}

export function parseMediaPlan(output, kind) {
  const call = output?.toolCalls?.find(tool => tool.name === mediaChoiceTool.name);
  const raw = call?.arguments ?? output?.text?.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
  if (typeof raw !== 'string' || raw.length > 8000) return null;
  try { return validMediaOptions(JSON.parse(raw), kind); } catch { return null; }
}

export function mediaReply(kind, brief, options, credits = 0, note = '') {
  return { text: '选一个' + noun[kind] + '创作方向，或写下自己的想法。', credits,
    mediaGuide: { kind, options: options ?? templateOptions(kind, brief), source: options ? 'model' : 'preset', note } };
}

export function selectedMediaPrompt(brief, direction) {
  const original = brief.trim();
  return (original && !direction.includes(original) ? original + '\n' : '') + direction.trim();
}

export function mediaImageArgs(brief, prompt, references) {
  const dimensions = brief.match(/\b(\d{3,4})\s*[x×*]\s*(\d{3,4})\b/i);
  const ratio = brief.match(/\b([1-4])\s*[:：]\s*([1-4])\b/);
  const preset = sizePresets.find(([size, label]) => size !== 'custom' &&
    ((dimensions && size === dimensions.slice(1).join('x')) || (ratio && label.startsWith(ratio.slice(1).join(':') + ' '))));
  const count = brief.match(/(\d+|[一两二三四五六七八九十])\s*张/u)?.[1];
  const quantity = Number(count) || ({一:1,两:2,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10}[count] ?? 1);
  const styleFor = value => imageTypes.find(type => value.includes(type)) ??
    [[/白底|纯白背景/u,'白底图'],[/细节|微距/u,'细节图'],[/场景/u,'场景图']].find(([pattern])=>pattern.test(value))?.[1];
  return {prompt, count: Math.min(4,Math.max(1,quantity)),
    platform: platforms.find(value => value.split('/').some(name => brief.includes(name))) ?? '通用/其他',
    imageType: styleFor(brief) ?? styleFor(prompt) ?? '营销图',
    size: preset?.[0] ?? '1024x1024', referenceImages: references.map(pic => pic.ref).slice(0,12)};
}

export function mediaCapabilityStatus(catalog, kind) {
  const plugin = catalog.items?.find(item => item.id === kind);
  const choices = kind === 'image' ? [{capabilityId:'image.main-image',label:'图片生成'}] : Object.values(videoInputs);
  const enabled = choices.filter(({capabilityId}) => plugin?.enabled !== false &&
    plugin?.capabilities?.some(cap => cap.id === capabilityId && cap.available));
  return enabled.length ? '当前可用：' + enabled.map(item => item.label).join('、') :
    '当前工作区尚未配置' + noun[kind] + '生成服务，可以先选好方向。';
}

// Transfer only to the corresponding editor in this tab and workspace.
let videoDraft;
export function openMediaVideo(ctx, id, prompt, image) {
  videoDraft = {account:ctx.account.id, workspace:ctx.workspace.id, id, prompt, imageId:image?.id};
  ctx.go('desk/video/prompt/' + encodeURIComponent(id));
}

export function takeMediaVideo(ctx) {
  if (!videoDraft || ctx.args?.[1] !== 'prompt' || ctx.args[2] !== videoDraft.id ||
    ctx.account.id !== videoDraft.account || ctx.workspace.id !== videoDraft.workspace) return null;
  const draft = videoDraft;
  videoDraft = undefined;
  return draft;
}
