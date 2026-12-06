import { availableGuidance } from './library-collections.js';
import { summarizeMessages } from './live-agent-store.js';

const resourceTools = new Set(['search_products','list_tasks','list_drafts','search_knowledge','search_assets']);
const writeTools = new Set(['create_listing_draft','resize_image','remember','generate_image','suggest_media_directions']);
const connectorPreferences = { webdav:'agentWebdavAccess', feishu:'agentFeishuAccess' };

export function allowedAgentTool(prefs, name) {
  if (name === 'open_page' && prefs?.agentPageNavigation === false) return false;
  if (prefs?.agentDecision === 'read' && (writeTools.has(name) || name === 'open_page')) return false;
  return prefs?.agentCrossSearch !== false || !resourceTools.has(name);
}

export async function requireAgentWrite(ctx) {
  await refreshAgentPolicy(ctx);
  if (ctx.chatPreferences.agentDecision === 'read') throw new Error('安全中心已将智能体设为只读。');
}

export function allowedConnector(prefs, id) {
  return Object.hasOwn(connectorPreferences,id) && prefs?.[connectorPreferences[id]] !== false;
}

export async function refreshAgentPolicy(ctx) {
  const { preferences } = await ctx.api('/v1/settings');
  if (!preferences || typeof preferences !== 'object') throw new Error('无法核对当前工作区的智能体权限。');
  Object.assign(ctx.chatPreferences ??= {}, preferences);
}

export async function teamGuidance(ctx, text, selected) {
  if (ctx.chatPreferences?.agentTeamMode !== 'enabled' || selected.length ||
      !/(?:专家团|团队|协作|审阅团|评审团|会审)/u.test(text)) return selected;
  const entries = await ctx.all('/v1/library?enabled=true');
  const teams = availableGuidance(entries).filter(entry => entry.kind === 'team');
  const matches = teams.filter(team => text.includes(team.name));
  const chosen = matches.length === 1 ? matches[0] : teams.length === 1 ? teams[0] : null;
  return chosen ? [chosen.id] : selected;
}

export function recentHistory(thread,user,economy) {
  const history=thread.messages.filter(message=>message.sequence>thread.summaryThrough && message.sequence<user.sequence &&
    message.content.text?.trim() && message.content.status!=='running');
  const firstUser=history.findIndex((message,i)=>i>=history.length-(economy?6:20) && message.role==='user');
  const split=firstUser<0?history.length:firstUser;
  const summary=summarizeMessages(thread.summary,history.slice(0,split));
  const messages=history.slice(split).map(message=>({role:message.role==='user'?'user':'assistant',
    content:(message.role==='tool'?'已确认的工具结果：':'')+message.content.text.slice(0,economy?1800:7010)}));
  return {summary:economy?summary.slice(-1000):summary,messages};
}
