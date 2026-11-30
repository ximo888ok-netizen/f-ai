import { randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { builtinScenes, vocRules } from './customer-scenes-data.js';
import { compliance, fold, grams, similarity } from './sales-content-rules.js';
import policy from './sales-content-policy.json' with { type:'json' };

export const customerPolicy=policy.customer;
export const decisionFields=`message_id::text AS "messageId",reply_id::text AS "replyId",scene_id AS "sceneId",
  scene_version AS "sceneVersion",confidence::float AS conf,action,reason,light,candidates,quality,
  withdrawn_at AS "withdrawnAt",created_at AS "createdAt"`;

export async function scenesFor(db,workspaceId) {
  const saved=await rows(db,'SELECT intent,version,card FROM workspace_service_scenes WHERE workspace_id=$1',[workspaceId]);
  const catalog=new Map(builtinScenes);
  for (const item of saved) catalog.set(item.intent,{...item.card,intent:item.intent,version:item.version});
  return catalog;
}

export async function thresholdFor(db,workspaceId) {
  const settings=await row(db,`SELECT auto_reply_threshold::float AS threshold,brands
    FROM workspace_content_preferences WHERE workspace_id=$1`,[workspaceId]);
  return {threshold:settings?.threshold ?? customerPolicy.autoReplyThreshold,brands:settings?.brands ?? []};
}

function clean(value) {
  return fold(value).replace(/[^\p{L}\p{N}]/gu,'');
}

function matchScene(content,inventory,productId) {
  const normalized=clean(content);
  const words=grams(content);
  const matches=[];
  for (const card of inventory.values()) {
    if (!card.enabled || (card.productId && card.productId!==productId)) continue;
    const exact=card.keywords.find(word=>normalized===clean(word));
    const phrase=!card.exact && card.keywords.find(word=>normalized.includes(clean(word)));
    const lexical=Math.max(...card.keywords.map(word=>similarity(words,grams(word))));
    const score=exact?1:phrase?0.86+0.13*lexical:card.exact?0:0.69*lexical;
    if (score) matches.push({card,conf:Math.round(score*1000)/1000,highRisk:card.risk==='high' && (exact || phrase) ? 1 : 0});
  }
  return matches.sort((a,b)=>b.highRisk-a.highRisk || b.conf-a.conf ||
    Number(Boolean(b.card.productId))-Number(Boolean(a.card.productId)) ||
    a.card.intent.localeCompare(b.card.intent))[0] ?? {card:null,conf:0};
}

const personalData=[
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,
  /(?<!\d)(?:\+?86[\s-]*)?1[3-9]\d(?:[\s-]*\d){8}(?!\d)/g,
  /(?<!\d)\d{17}[\dX](?!\d)/gi,
  /[\p{Script=Han}\d]{2,}(?:省|市|区|县|镇|乡|街道)[\p{Script=Han}\d\-]{2,}(?:路|街|巷|小区|号|栋|室)/gu,
];
export function redact(value) {
  return personalData.reduce((result,pattern)=>result.replace(pattern,'[隐私信息]'),value.normalize('NFKC'));
}

export function qualityChecks(content,brands=[]) {
  const value=fold(content);
  const review=compliance(content,brands);
  return [
    ['promise','A',/保证|绝对|一定|百分百|包退包换/u.test(value)],
    ['compliance','A',review.severity==='A'],
    ['privacy','A',redact(content)!==content.normalize('NFKC')],
    ['price_leak','B',/低于成本价|内部价|同行价/u.test(value)],
    ['tone','B',/你懂不懂|自己看|不关我事|爱买不买/u.test(value)],
    ['length','C',Array.from(value).length>customerPolicy.maxReplyLength],
  ].map(([rule,level,flagged])=>({rule,level,passed:!flagged,score:flagged?0:1}));
}

export function riskFailed(checks) {
  return checks.some(check=>!check.passed && check.level==='A');
}

async function agentWithdrawals(db,workspaceId,agent,sceneId,version) {
  return (await row(db,`SELECT count(*)::int AS count FROM service_training_samples
    WHERE workspace_id=$1 AND agent_id=$2 AND scene_id=$3 AND scene_version=$4 AND reason='withdraw'`,
  [workspaceId,agent,sceneId,version])).count;
}

export async function trainingSample(db,context,decision,buyer,bot,human,reason) {
  const agent=reason==='qc_fail'?null:context.accountId;
  await db.query(`INSERT INTO service_training_samples
    (id,workspace_id,message_id,agent_id,scene_id,scene_version,buyer_text,bot_answer,human_answer,reason)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(workspace_id,message_id,reason) DO NOTHING`,
    [randomUUID(),context.workspaceId,decision.messageId,agent,decision.sceneId,decision.sceneVersion,
      redact(buyer),redact(bot),redact(human ?? ''),reason]);
  const count=reason==='withdraw' && decision.sceneId ?
    await agentWithdrawals(db,context.workspaceId,agent,decision.sceneId,decision.sceneVersion):0;
  return {count,stopped:count>=customerPolicy.withdrawStopLimit};
}

export async function collectVoc(db,workspaceId,productId,content) {
  if (!productId) return;
  const normalized=clean(content);
  const tags=vocRules.filter(([, ,phrases])=>phrases.some(word=>normalized.includes(clean(word)))).map(([,tag])=>tag);
  if (!tags.length) return;
  await db.query(`INSERT INTO service_voc_daily(workspace_id,product_id,day,tag,hits)
    SELECT $1,$2,(now() AT TIME ZONE 'Asia/Shanghai')::date,tag,1 FROM unnest($3::text[]) AS keys(tag)
    ON CONFLICT(workspace_id,product_id,day,tag) DO UPDATE SET hits=service_voc_daily.hits+1`,[workspaceId,productId,tags]);
}

function routing(current,first,card,conf,count,withdrawals,threshold) {
  if (first) return ['handoff','first_turn'];
  if (threshold>=1) return ['handoff','manual_threshold'];
  if (!card || conf<customerPolicy.suggestThreshold) return ['handoff','low_confidence'];
  if (card.risk==='high') return ['suggested','high_risk'];
  if (withdrawals>=customerPolicy.withdrawStopLimit) return ['suggested','withdraw_pause'];
  if (count>=customerPolicy.repeatPauseLimit) return ['suggested','repeat_pause'];
  if (current.state==='human') return ['suggested','human_mode'];
  if (card.mode==='suggest') return ['suggested','scene_requires_review'];
  if (conf>=threshold) return ['sent','high_confidence'];
  if (card.safe && card.risk==='low') return ['sent','safe_scene'];
  return ['suggested','medium_confidence'];
}

export async function readSceneDecision(db,workspaceId,conversationId,messageId) {
  return row(db,`SELECT ${decisionFields} FROM service_scene_decisions
    WHERE workspace_id=$1 AND conversation_id=$2 AND message_id=$3`,[workspaceId,conversationId,messageId]);
}

async function saveDecision(db,context,current,created,decision,assistant) {
  return row(db,`INSERT INTO service_scene_decisions(workspace_id,conversation_id,message_id,reply_id,scene_id,scene_version,
    confidence,action,reason,light,candidates,quality) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb)
    RETURNING ${decisionFields}`,[context.workspaceId,current.id,created.id,assistant?.id ?? null,decision.sceneId,decision.sceneVersion,
    decision.conf,decision.action,decision.reason,decision.light,JSON.stringify(decision.candidates),JSON.stringify(decision.quality)]);
}

export async function resolveSceneTurn(db,context,current,created,makeAssistant) {
  const {workspaceId}=context;
  const [cards,settings,first]=await Promise.all([
    scenesFor(db,workspaceId),thresholdFor(db,workspaceId),
    row(db,`SELECT NOT EXISTS (SELECT 1 FROM service_messages WHERE workspace_id=$1 AND conversation_id=$2
      AND sender='customer' AND id<>$3) AS first,
      $4::timestamptz<now()-($5::integer*interval '1 minute') AS idle`,
    [workspaceId,current.id,created.id,current.updatedAt,customerPolicy.sessionIdleMinutes]),
  ]);
  const {card,conf}=matchScene(created.content,cards,current.productId);
  const id=card?.intent ?? null;
  const version=card?.version ?? null;
  const [repeats,withdrawals]=card?await Promise.all([
    row(db,`SELECT count(*)::int AS count FROM service_scene_decisions WHERE workspace_id=$1 AND conversation_id=$2
      AND scene_id=$3 AND scene_version=$4 AND reason<>'first_turn'`,[workspaceId,current.id,id,version]),
    agentWithdrawals(db,workspaceId,current.operatorId ?? current.accountId,id,version),
  ]):[{count:0},0];
  let [action,reason]=routing(current,first.first,card,conf,repeats.count,withdrawals,settings.threshold);
  if (first.idle && !first.first && action==='sent') [action,reason]=['handoff','idle_timeout'];
  const visible=card && action!=='handoff'?[card.answer,...card.variants].slice(0,customerPolicy.maxSuggestions):[];
  const rubric=visible.map(value=>qualityChecks(value,settings.brands));
  const failIndex=rubric.findIndex(riskFailed);
  const candidates=visible.filter((_,index)=>!riskFailed(rubric[index]));
  if (failIndex>=0) [action,reason]=candidates.length?['suggested','quality_hold']:['handoff','quality_hold'];
  const light=Boolean(card?.needLight || card?.risk==='high' || (action==='sent' && conf<customerPolicy.lowConfidenceLightThreshold) || failIndex>=0);
  const assistant=action==='sent'?await makeAssistant(candidates[0]):null;
  const decision=await saveDecision(db,context,current,created,{sceneId:id,sceneVersion:version,conf,action,reason,light,
    candidates:action==='suggested'?candidates:[],quality:rubric},assistant);
  if (failIndex>=0) await trainingSample(db,context,decision,created.content,visible[failIndex],null,'qc_fail');
  const state=action==='handoff'?'human':current.state;
  await db.query(`UPDATE service_conversations SET state=$3,skill_group=COALESCE($4,skill_group),updated_at=now()
    WHERE workspace_id=$1 AND id=$2`,[workspaceId,current.id,state,action==='handoff'?(card?.skillGroup ?? 'general'):null]);
  return {created,assistant,decision,state};
}

export async function qualityCheckedKnowledgeReply(db,context,current,created,content,makeAssistant) {
  const settings=await thresholdFor(db,context.workspaceId);
  const checks=qualityChecks(content,settings.brands);
  const blocked=riskFailed(checks);
  const assistant=blocked?null:await makeAssistant(content);
  const decision=await saveDecision(db,context,current,created,{sceneId:null,sceneVersion:null,conf:0,
    action:blocked?'handoff':'sent',reason:blocked?'quality_hold':'knowledge',light:blocked,candidates:[],quality:[checks]},assistant);
  if (blocked) {
    await trainingSample(db,context,decision,created.content,content,null,'qc_fail');
    await db.query(`UPDATE service_conversations SET state='human',skill_group=COALESCE(skill_group,'general')
      WHERE workspace_id=$1 AND id=$2`,[context.workspaceId,current.id]);
  }
  return {assistant,state:blocked?'human':current.state};
}
