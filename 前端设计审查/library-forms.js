import { field, h, input, select, textarea } from './live-ui.js';

export const libraryKinds = { expert:'专家', team:'专家团', skill:'技能' };
export const skillActions = { 'copy-review':'文案措辞检查', 'sku-review':'商品 SKU 核对', 'model-chat':'模型对话' };
export const skillActionOf = entry => entry.skillAction ?? 'model-chat';

export function libraryFields(entry, related = []) {
  const skill = entry.kind === 'skill';
  const name = input('name', 'required maxlength="100" value="' + h(entry.name) + '"');
  const description = textarea('description', 'maxlength="500"', entry.description);
  const instructions = textarea('instructions', 'required maxlength="2000"', entry.instructions);
  if (skill) return field('技能名称', name) + field('技能说明', description) +
    field('执行方式', select('skillAction', Object.entries(skillActions), skillActionOf(entry))) + field('执行说明或模型指令', instructions);
  const team = entry.kind === 'team';
  const options = related.map(row => [row.id, row.name + (row.enabled ? '' : '（已停用）')]);
  return field('名称', name) + field('行业与场景', description) + field('角色和工作要求', instructions) +
    field(team ? '成员专家（最多六位）' : '挂载技能（最多六个）', select('relatedIds', options, entry.relatedIds, team ? 'multiple required' : 'multiple'));
}

export function libraryDefinition(data) {
  const relatedIds = data.getAll('relatedIds');
  if (relatedIds.length > 6) throw new Error('最多选择六个关联条目。');
  return {
    name:data.get('name').trim(), description:data.get('description').trim(), instructions:data.get('instructions').trim(), relatedIds,
    ...(data.has('skillAction') ? {skillAction:data.get('skillAction')} : {}),
  };
}
