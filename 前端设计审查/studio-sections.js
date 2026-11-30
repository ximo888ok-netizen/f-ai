export const deskSections = {
  image: { label: '图片生成' },
  'customer-service': { label: 'AI客服', links: [['快捷话术', 'customer/replies'], ['查看知识库', 'resources']] },
  operations: { label: 'AI运营', links: [['查看店铺', 'shops'], ['运营台账', 'commerce'], ['商品档案', 'products'], ['投放收益测算', 'roi']] },
  video: { label: '视频生成' },
  copywriting: { label: '电商文案', links: [['创作文案', 'create/copywriting']] },
};

export function productionSection(route, args) {
  if (route === 'desk') return Object.hasOwn(deskSections, args[0]) ? args[0] : 'image';
  if (route === 'create' && Object.hasOwn(deskSections, args[0])) return args[0];
  if (['shops', 'products', 'roi', 'drafts', 'commerce'].includes(route)) return 'operations';
  if (route === 'customer') return 'customer-service';
  if (['copy-review', 'copy-drafts'].includes(route)) return 'copywriting';
  if (['psd', 'image-plans'].includes(route) || (route === 'media' && args[0] === 'images')) return 'image';
  if (route === 'media' && ['storyboards', 'video'].includes(args[0])) return 'video';
  return '';
}

const workspaceAliases = { workbench: 'home', 'home/new': 'chat/new', welcome: 'home', assistant: 'schedules', image: 'create/image', video: 'create/video',
  copy: 'create/copywriting', service: 'customer', ops: 'shops',
  'desk-mainimg': 'create/image/image.main-image', 'desk-skuimg': 'media/images',
  'desk-detailimg': 'media/images', 'desk-retouch': 'media/images',
  'desk-quickfilm': 'create/video/video.from-image', 'desk-direct': 'media/storyboards',
  'desk-promptfilm': 'create/video/video.compose', 'desk-structure': 'create/video/video.reference',
  'desk-replace': 'create/video/video.replace-product', 'desk-speech': 'create/models/model.speech',
  'desk-roi': 'roi', 'desk-cloud': 'shops', 'desk-publish': 'create/operations/operations.publish',
  'desk-products': 'products', 'desk-categories': 'products/categories', 'desk-imports': 'products/transfers',
  'desk-exports': 'products/transfers', 'desk-saved': 'library', 'desk-history': 'tasks' };
const embedded = { customer: 'customer-service', commerce: 'operations', 'copy-review': 'copywriting' };
export function workbenchRoute(fragment) {
  const target = Object.hasOwn(workspaceAliases, fragment) ? workspaceAliases[fragment] : fragment;
  if (!target) return 'chat/new';
  if (target === 'desk') return 'desk/image';
  const [entry, ...tail] = target.split('/');
  return Object.hasOwn(embedded, entry) ? ['desk', embedded[entry], ...tail].join('/') : target;
}
