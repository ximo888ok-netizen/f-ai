export const shopManagementRoute = 'desk/customer-service/shops';

export function workspaceInvitationToken(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : '';
}

const shopManagementAliases = new Set([
  'shops', 'customer/shops', 'customer/platforms', 'desk/customer-service/platforms',
  'desk/operations/shops', 'commerce/shops',
]);

export const deskSections = {
  image: { label: '图片生成' },
  'customer-service': { label: 'AI客服' },
  operations: { label: 'AI运营', links: [['商品档案', 'products']] },
  video: { label: '视频生成' },
  copywriting: { label: '电商文案' },
};

export function productionSection(route, args) {
  if (route === 'desk') return Object.hasOwn(deskSections, args[0]) ? args[0] : 'image';
  if (route === 'create' && Object.hasOwn(deskSections, args[0])) return args[0];
  if (['products', 'roi', 'drafts', 'commerce'].includes(route)) return 'operations';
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
  'desk-exports': 'products/transfers', 'desk-saved': 'capabilities/favorites', 'desk-history': 'tasks' };
const embedded = { customer: 'customer-service', commerce: 'operations', 'copy-review': 'copywriting' };
export const mediaSkillTypes = {image:'图片', video:'视频'};
export const mediaSkillRoute = (kind,id) => 'capabilities/skills/' + kind + (id ? '/' + encodeURIComponent(id) : '');
export function workbenchRoute(fragment) {
  const target = Object.hasOwn(workspaceAliases, fragment) ? workspaceAliases[fragment] : fragment;
  if (shopManagementAliases.has(target)) return shopManagementRoute;
  if (!target) return 'chat/new';
  if (target === 'desk') return 'desk/image';
  const [entry, ...tail] = target.split('/');
  if (entry === 'data') return tail[0] === 'files' ? 'assets' : 'resources';
  if (entry === 'desk' && Object.hasOwn(mediaSkillTypes,tail[0]) && tail[1] === 'skills') {
    return [mediaSkillRoute(tail[0]),...tail.slice(2)].join('/');
  }
  return Object.hasOwn(embedded, entry) ? ['desk', embedded[entry], ...tail].join('/') : target;
}
