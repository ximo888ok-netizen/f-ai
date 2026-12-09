import { path } from './live-ui.js';
import { availableGuidance } from './library-collections.js';
import { cardTitle } from './live-task-fields.js';
import { mediaSkillRoute } from './studio-sections.js';

const pinyin = new Intl.Collator('zh-u-co-pinyin');
const initials = 'abcdefghjklmnopqrstwxyz';
// Beginning of each initial's range in the Chinese pinyin collation.
const first = [...'吖八嚓哒妸发嘎哈击咖拉妈拿噢趴七呥撒他挖夕压帀'];
const han = /\p{Script=Han}/u;
const normalize = value => value.normalize('NFKC').trim().toLowerCase();
const polyphonic = { 校:'jx', 行:'hx', 重:'cz', 长:'cz', 乐:'ly', 调:'dt', 传:'cz', 藏:'cz', 量:'l', 朝:'cz', 单:'dsc' };

function matchesPinyin(text, term) {
  const tokens = text.match(/[\p{Script=Han}]|[a-z\d]+/gu) ?? [];
  return tokens.length >= term.length && tokens.slice(0, term.length).every((token, at) => {
    if (!han.test(token)) return token[0] === term[at];
    if (Object.hasOwn(polyphonic, token)) return polyphonic[token].includes(term[at]);
    for (let index = first.length - 1; index > 0; index--) {
      if (pinyin.compare(token, first[index]) >= 0) return initials[index] === term[at];
    }
    return term[at] === 'a';
  });
}

export function navigationMatches(entries, query) {
  const term = normalize(query);
  if (!term) return entries;
  return entries.map(entry => {
    const label = normalize(entry.label);
    const score = label === term ? 0 : label.startsWith(term) ? 1 : label.includes(term) ? 2 :
      entry.keywords?.some(word => normalize(word).includes(term)) ? 3 :
        /^[a-z\d]+$/.test(term) && matchesPinyin(label, term) ? 4 : 5;
    return { entry, score };
  }).filter(match => match.score < 5).sort((a, b) => a.score - b.score).map(match => match.entry);
}

const aliases = {
  account:['积分额度', '余额', '额度', '充值', '积分流水'], credits:['余额', '额度', '充值', '积分流水'],
  'copy-review':['违禁词', '敏感词', '广告法', '禁用词', '标题校验'],
  customer:['退货', '退款', '售后', '会话'], commerce:['退货', '退款', '售后', '店铺订单'],
  library:['AI资产','我的作品','生成记录','成品'], capabilities:['专家', '技能','工具','工具库','插件'],
  knowledge:['资料'], resources:['资料','知识库中心'], assets:['素材库','上传素材','参考图'],
};

const imageAliases = [
  [/主图|白底/u, ['主图', '白底图', '商品图']],
  [/抠图|换背景|去背景|背景移除|背景替换/u, ['抠图', '换背景', '去背景', '透明底']],
];

function workbenchToolRoute(tool) {
  if (tool.endpoint) return '#customer';
  if (tool.id === 'image.main-image') return '#desk/image';
  if (tool.id.startsWith(tool.pluginId + '.skill-')) return '#' + mediaSkillRoute(tool.pluginId,tool.id);
  return '#create/' + path(tool.pluginId) + '/' + path(tool.id);
}

export function pageEntry(href, label) {
  return { href, label, group:href.startsWith('#settings') ? '设置' : '页面', keywords:[...(aliases[href.slice(1)] ?? [])] };
}

export async function loadWorkspaceSearch(ctx) {
  const calls = [ctx.api('/v1/plugins'), ctx.all('/v1/library'), ctx.api('/v1/models'), ctx.api('/v1/tasks?limit=10'),
    ctx.manager && !ctx.merchant ? ctx.api('/v1/settings') : null];
  const [catalog, library, models, tasks, settings] = await Promise.allSettled(calls);
  const plugins = catalog.status === 'fulfilled' ? [...catalog.value.items, catalog.value.models] : [];
  const tools = [];
  for (const plugin of plugins) {
    if (!plugin.enabled || (plugin.id === 'operations' && !ctx.manager)) continue;
    for (const tool of plugin.capabilities) {
      const label = cardTitle(tool);
      const selectableModel = !tool.endpoint && !tool.id.includes('.skill-') && tool.id !== 'model.voice-turn';
      tools.push({ id:tool.id, pluginId:tool.pluginId, selectableModel, label, group:'工具', keywords:[plugin.name, tool.name,
        ...imageAliases.flatMap(([pattern, words]) => pattern.test(label + tool.name) ? words : [])],
        href:ctx.merchant && !tool.endpoint ? '/' + workbenchToolRoute(tool) : workbenchToolRoute(tool) });
    }
  }
  const guidance = library.status === 'fulfilled' ? availableGuidance(library.value) : [];
  const guidanceEntries = guidance.map(({ id, name, kind }) => ({
    label:name, group:'工具', href:(ctx.merchant ? '#library/' : kind === 'skill' ? '#skills/' : '#library/experts/') + path(id),
  }));
  const modelEntries = (models.status === 'fulfilled' ? models.value.items : []).flatMap(model => {
    const tool = model.capabilities.map(id => tools.find(item => item.id === id)).find(Boolean);
    let href = ctx.merchant ? '#models' : tool?.href;
    if (!ctx.merchant && tool?.selectableModel) href = '#create/' + path(tool.pluginId) + '/' + path(tool.id) + '/model/' + path(model.id);
    return href ? [{ label:model.name || model.model || model.id, keywords:[model.model, model.id].filter(Boolean), group:'工具', href }] : [];
  });
  const recent = tasks.status === 'fulfilled' ? [...new Set(tasks.value.items.map(task => task.capabilityId))] : [];
  const settingsEntries = ctx.isSuperAdmin && settings.status === 'fulfilled' && settings.value?.runtimeModelSettings
    ? [pageEntry('#settings/models', '模型设置')] : [];
  return {
    entries:[...tools, ...guidanceEntries, ...modelEntries, ...settingsEntries],
    recent:recent.map(id => tools.find(item => item.id === id)).filter(Boolean).slice(0, 4),
    incomplete:[catalog, library, models].some(result => result.status === 'rejected'),
  };
}
