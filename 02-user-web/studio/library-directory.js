import { h } from './live-ui.js';
import { studioIcon as icon } from './studio-icons.js';
import { bindPopover } from './live-popover.js';
import { collections, directoryRecords, matchingRecords } from './library-collections.js';
import { mediaSkillRoute, mediaSkillTypes } from './studio-sections.js';
import { skillStateLabel } from './media-skill-desk.js';
import { describeError } from './studio-errors.js';

const sections = {
  experts: ['专家', 'members'],
  skills: ['技能', 'capabilities'],
  connections: ['连接器', 'connections'],
  catalog: ['插件市场', 'data'],
  workbenches: ['工作台市场', 'desk'],
};
const sorts = [['default','综合'], ['links','最多关联'], ['recent','最新']];
const choice = (key,value,label) => '<button type="button" data-lib-' + key + '="' + h(value) + '">' + h(label) + '</button>';
const link = (route,label) => '<a href="#' + h(route) + '">' + h(label) + '</a>';

export function libraryTabs(current) {
  return '<nav class="lib-tabs" aria-label="能力类别">' + Object.entries(sections).map(([id,[label,glyph]]) =>
    '<a href="#capabilities/' + id + '"' + (id === current ? ' aria-current="page"' : '') + '>' + icon(glyph) + label + '</a>').join('') + '</nav>';
}

function featureCard(group, entries) {
  const examples = entries.filter(entry => entry.groups.has(group.id)).slice(0, 3);
  return '<section class="card lib-feature"><button class="lib-banner lib-tone-' + group.id +
    '" type="button" data-lib-group="' + group.id + '" aria-label="浏览' + group.label + '"><strong>' + group.label +
    '</strong></button><div class="lib-examples">' + (examples.length ? examples.map(entry =>
      '<a href="#' + h(entry.route) + '"><span>' + h(entry.name) + '</span>' + icon('arrow') + '</a>').join('') :
      '<small>暂无条目</small>') + '</div></section>';
}

function featuredSkills(records) {
  const picks = records.filter(entry => entry.kind === 'skill' && ['已启用','可运行'].includes(entry.status))
    .sort((a,b) => b.connections - a.connections).slice(0,2);
  if (!picks.length) return '';
  return '<section class="lib-skill-highlights" aria-label="推荐技能"><h2>推荐技能</h2><div>' +
    picks.map(entry => '<a class="card lib-spotlight" href="#' + h(entry.route) + '"><span class="lib-avatar">' +
      icon(collections.find(group => entry.groups.has(group.id))?.icon || 'capabilities') + '</span><span><strong>' +
      h(entry.name) + '</strong><small>' + h(entry.description || entry.tags.join(' · ')) + '</small></span>' +
      icon('arrow') + '</a>').join('') + '</div></section>';
}

function catalogCard(entry) {
  const group = entry.kind === 'team' ? collections[3] : collections.find(item => entry.groups.has(item.id));
  const chips = [entry.builtin ? '内置' : '工作区自建', ...entry.tags.slice(0,2)];
  const avatar = '<span class="lib-avatar ' + (entry.builtin && entry.kind !== 'skill' && group ? 'lib-portrait ' : '') + 'lib-tone-' + (group?.id ?? 'plain') + '">' +
    icon(entry.kind === 'team' ? 'members' : group?.icon ?? 'capabilities') + '</span>';
  const card = '<a class="card lib-record" href="#' + h(entry.route) + '"><div class="lib-record-head">' + avatar +
    '<div><h3>' + h(entry.name) + '</h3><p>' + h(entry.description || entry.instructions) + '</p></div></div>' +
    '<div class="lib-tags">' + chips.map(tag => '<span>' + h(tag) + '</span>').join('') + '</div><div class="lib-meta">' +
    '<span>' + icon('connections') + h(entry.detail) + '</span><small>' + h(entry.status) + '</small></div></a>';
  if (entry.kind === 'expert' || entry.kind === 'team') {
    return '<div class="lib-record-wrap">' + card +
      '<a class="smallbtn lib-summon" href="#chat/new/' + entry.kind + '/' + encodeURIComponent(entry.id) + '">召唤对话</a></div>';
  }
  return card;
}

function actions(ctx, skills) {
  const label = skills ? '技能' : '专家';
  const links = [link('capabilities/favorites','我的收藏'),link('capabilities/harness','Harness 插件')];
  if(skills) links.unshift(link('capabilities/markets','技能套件与来源'));
  if (skills) links.unshift(link('copy-review','平台文案校验'));
  if (ctx.manager) {
    if (skills) links.unshift(link('skills/new','新增技能'));
    else links.unshift(link('library/experts/new/expert','新建专家'), link('library/experts/new/team','组建专家团'));
  }
  return '<button class="smallbtn lib-manage" type="button" popovertarget="library-menu">' + icon('data') +
    (ctx.manager ? '管理' + label : '更多操作') + '</button><div id="library-menu" class="studio-popover lib-menu" popover>' +
    links.join('') + '</div>';
}

export async function libraryDirectory(ctx, tab, initialQuery = '') {
  const skills = tab === 'skills', label = skills ? '技能' : '专家';
  const types = skills ? Object.entries(mediaSkillTypes) : [];
  const directories = types.map(([kind]) => ctx.api('/v1/media-skills/' + kind));
  const [entries, catalogs,{preferences}] = await Promise.all([ctx.all('/v1/library'), Promise.allSettled(directories),ctx.api('/v1/settings')]);
  const records = directoryRecords(entries);
  const notices = [];
  for (const [i, catalog] of catalogs.entries()) {
    const [kind, name] = types[i];
    if (catalog.status === 'rejected') { notices.push('商品' + name + '技能：' + describeError(catalog.reason)); continue; }
    for (const skill of catalog.value.items) records.push({
      id:skill.id, name:skill.title, kind:'skill', builtin:true, enabled:skill.models.length > 0,
      groups:new Set(['content',kind]), tags:['商品'+name,skill.group], description:skill.channels.join(' · '),
      detail:skill.cost + ' 积分 / 次', connections:0,
      status:skill.models.length ? '可运行' : skillStateLabel(skill), route:mediaSkillRoute(kind,skill.id),
    });
  }
  if (!ctx.active()) return;
  const scope = ctx.account.id + '/' + ctx.workspace.id + '/' + tab;
  const saved = history.state?.libraryDirectory;
  const state = saved?.scope === scope ? {...saved} :
    { scope, kind:skills ? 'skill' : 'expert', group:'all', sort:'default', query:initialQuery };
  const kinds = skills ? [['skill','技能'],['custom','自建技能']] : [['expert','专家'],['team','专家团']];
  const filters = [['all','全部'], ...types.map(([kind,name]) => [kind,'商品'+name]),
    ...(skills ? collections.map(group => [group.id,group.label]) : [['custom','工作区自建']])];
  ctx.html('<section class="lib-directory" aria-label="专家库与技能库"><h1 class="lib-sr">能力中心</h1>' +
    '<div class="lib-top">' + libraryTabs(tab) + '<div class="lib-tools"><label class="lib-search">' + icon('search') +
    '<input type="search" maxlength="100" aria-label="搜索' + label + '" placeholder="搜索' + label + '" value="' +
    h(state.query) + '"></label><a class="smallbtn" href="#capabilities/'+(skills?'installed':'mine')+'">'+(skills?'已安装技能':'我的专家')+'</a>' + actions(ctx,skills) + '</div></div>' +
    (preferences.recommendLibrary===false?'':skills ? featuredSkills(records) : '<div class="lib-features" role="group" aria-label="主题分类"></div>') +
    '<div class="lib-catalog-top"><div class="lib-kinds" role="group" aria-label="条目类型">' +
    kinds.map(([id,title]) => choice('kind',id,title)).join('') + '</div><div class="lib-sorts" role="group" aria-label="排序">' +
    sorts.map(([id,title]) => choice('sort',id,title)).join('') + '</div></div>' +
    '<div class="lib-filters" role="group" aria-label="分类筛选">' + filters.map(([id,title]) => choice('group',id,title)).join('') +
    '<label><input type="checkbox" data-lib-usable'+(state.usable?' checked':'')+'> 仅可用</label></div>' + notices.map(message => '<p role="status">'+h(message)+'</p>').join('') +
    '<div class="lib-records"></div><div class="lib-empty" hidden><p role="status">没有符合条件的条目。</p>' +
    '<button type="button" class="smallbtn" data-lib-reset>重置筛选</button></div></section>');
  const root = document.querySelector('.lib-directory');
  const grid = root.querySelector('.lib-records');
  const search = root.querySelector('input[type=search]');
  const menu = root.querySelector('#library-menu');
  bindPopover(root.querySelector('[popovertarget]'),menu,{end:true,signal:ctx.signal});
  let featuredKind;
  function update() {
    if (!skills && preferences.recommendLibrary!==false && state.kind !== featuredKind) {
      const pool = records.filter(entry => entry.kind === state.kind);
      root.querySelector('.lib-features').innerHTML = collections.map(group => featureCard(group,pool)).join('');
      featuredKind = state.kind;
    }
    const matches = matchingRecords(records,state).filter(e=>!state.usable || ['已启用','可运行'].includes(e.status));
    grid.innerHTML = matches.map(catalogCard).join('');
    root.querySelector('.lib-empty').hidden = matches.length > 0;
    for (const key of ['kind','sort','group']) {
      for (const b of root.querySelectorAll('[data-lib-' + key + ']')) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-lib-' + key) === state[key]));
      }
    }
    history.replaceState({...history.state, libraryDirectory:state},'');
  }
  for (const key of ['kind','sort']) ctx.click('lib-' + key, value => { state[key] = value; update(); });
  root.addEventListener('click',event => {
    const button = event.target.closest('[data-lib-group]');
    if (button) { state.group = button.dataset.libGroup; update(); }
  });
  ctx.click('lib-reset',() => {
    state.query = search.value = '';
    state.group = 'all';
    state.kind = skills ? 'skill' : 'expert';
    state.sort = 'default';
    state.usable = root.querySelector('[data-lib-usable]').checked = false;
    update();
    search.focus();
  });
  search.addEventListener('input',() => { state.query = search.value; update(); });
  root.querySelector('[data-lib-usable]').onchange=event=>{state.usable=event.target.checked;update();};
  update();
}
