
import { createHash, randomUUID } from 'node:crypto';
import { row, rows } from './db.js';
import { capabilityId } from './catalog.js';
import { registerReleaseCheck } from './version-help.js';
import { generalPreferences } from './general-preferences.js';
import { registerMemoryChanges } from './memory-changes.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { fileRulePattern } from './agent-file-policy.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, page, paginate, requireEnterprise, requireManager, route, text, uuid } from './http.js';

const notificationTags = ['Notifications'];
const settingsTags = ['Settings'];
const memoryTags = ['Memory'];
const notificationId = { type: 'string', pattern: '^[1-9][0-9]{0,17}$' };
const agentPreferences = {
  agentTeamMode:choice('enabled','disabled'), agentEconomy:bool, agentCrossSearch:bool,
  agentDecision:choice('confirm','read'), agentInjectionGuard:bool, agentSensitiveGuard:bool,
  agentWebdavAccess:bool, agentFeishuAccess:bool, agentPageNavigation:bool, agentBrowserControl:bool, agentDesktopControl:bool,
  agentAutoBackup:bool, agentBackupTotalMiB:integer(1,10240), agentBackupFileMiB:integer(1,10),
  agentFileRules:array(object({pattern:{type:'string',pattern:fileRulePattern,maxLength:101},access:choice('deny','allow')}),50),
};
const preferenceSchema = object({
  ...generalPreferences,
  ...agentPreferences,
  theme: choice('system', 'light', 'dark'),
  studioTheme: choice('glass', 'paper', 'jade', 'noir', 'tide', 'rose', 'amber'),
  studioMotion: choice('on', 'off'),
  studioStyle: choice('glass', 'pro'),
  favoriteCapabilities: { ...array(capabilityId, capabilityId.enum.length), uniqueItems: true },
  locale: choice('zh-CN', 'en-US'),
  chatFontSize: integer(1,6), chatWelcome: bool, chatShowChanges: bool,
  chatSendBehavior: choice('queue','interrupt'), chatDetail: choice('compact','detailed'),
  chatStarters: bool, chatFollowups: bool, userNickname: text(80,0), assistantNickname: text(80,0),
  replyStyle: choice('default','professional','friendly','direct','creative','practical','witty','coaching'),
  standingInstructions: text(1500,0), assistantPersona:text(1500,0), localMemoryEnabled:bool,
  auxiliaryModelId: text(128,0), cloudMemory:bool, chatSkillShortcuts:bool,
  onboardingStep: integer(0, 6),
  sidebarMenu: object({ primary: array(text(40, 1), 12), more: array(text(40, 1), 12) }, ['primary', 'more']),
  favoriteInspirations: { ...array(text(80, 1), 200), uniqueItems: true },
  doNotDisturb: bool, taskNotifications: bool, memberNotifications: bool, rightsNotifications: bool, rememberConversations: bool, syncAgentConversations: bool,
}, []);

export function registerSupport(app, db, runtimeModelSettings = false) {
  registerReleaseCheck(app);
  route(app,'GET','/v1/settings/activity',{tags:settingsTags,summary:'Summarize your task activity by UTC day',
    response:{200:object({items:array(object({day:{type:'string',format:'date'},tasks:integer(0,2147483647),
      complete:integer(0,2147483647)}),366)})}},async r=>({items:await rows(db,`
      SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,count(*)::int AS tasks,
        count(*) FILTER(WHERE state='succeeded')::int AS complete FROM tasks
      WHERE workspace_id=$1 AND account_id=$2 AND created_at>=((now() AT TIME ZONE 'UTC')::date-364) AT TIME ZONE 'UTC'
      GROUP BY day ORDER BY day DESC`,[r.context.workspaceId,r.context.accountId])}));
  route(app, 'GET', '/v1/notifications', {
    tags: notificationTags, summary: 'List notifications and unread count', querystring: page,
  }, async request => {
    const { workspaceId, accountId } = request.context;
    const [items, count] = await Promise.all([
      rows(db, 'SELECT id::text, type, data, read_at AS "readAt", created_at AS "createdAt" FROM notifications WHERE workspace_id = $1 AND account_id = $2 ORDER BY notifications.id DESC LIMIT $3 OFFSET $4', [workspaceId, accountId, ...paginate(request.query)]),
      row(db, 'SELECT count(*)::integer AS unread FROM notifications WHERE workspace_id = $1 AND account_id = $2 AND read_at IS NULL', [workspaceId, accountId]),
    ]);
    return { items, unread: count.unread };
  });

  route(app, 'POST', '/v1/notifications/:id/read', {
    tags: notificationTags, summary: 'Mark a notification as read', params: object({ id: notificationId }),
  }, async (request, reply) => {
    const item = await row(db, 'UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE workspace_id = $1 AND account_id = $2 AND id = $3 RETURNING id', [request.context.workspaceId, request.context.accountId, request.params.id]);
    if (!item) throw notFound('Notification');
    reply.code(204).send();
  });

  route(app, 'POST', '/v1/notifications/read-all', {
    tags: notificationTags, summary: 'Mark current member notifications as read',
  }, async (request, reply) => {
    await db.query('UPDATE notifications SET read_at = now() WHERE workspace_id = $1 AND account_id = $2 AND read_at IS NULL', [request.context.workspaceId, request.context.accountId]);
    reply.code(204).send();
  });

  route(app, 'GET', '/v1/settings', { tags: settingsTags, summary: 'Read member preferences for the current workspace' }, async request => {
    const result = await row(db, 'SELECT preferences FROM account_settings WHERE workspace_id = $1 AND account_id = $2', [request.context.workspaceId, request.context.accountId]);
    return { preferences: result?.preferences ?? {}, runtimeModelSettings };
  });

  route(app, 'PATCH', '/v1/settings', {
    tags: settingsTags, summary: 'Persist validated member preferences', body: preferenceSchema,
    querystring:object({fileRulesRevision:integer(0,2147483646)},[]),
  }, async request => db.transaction(async tx=>{
    const key=[request.context.workspaceId,request.context.accountId];
    let patch=request.body;
    if(request.body.agentFileRules){
      const patterns=request.body.agentFileRules.map(rule=>rule.pattern.trim().toLowerCase());
      if(patterns.includes('') || new Set(patterns).size!==patterns.length)throw invalid('文件名规则必须非空且唯一。');
      await tx.query("INSERT INTO account_settings(workspace_id,account_id,preferences) VALUES($1,$2,'{}') ON CONFLICT DO NOTHING",key);
      const current=await row(tx,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2 FOR UPDATE',key);
      const revision=current.preferences.agentFileRulesRevision??0;
      if(request.query.fileRulesRevision!=null && revision!==request.query.fileRulesRevision)throw new ApiError(409,'AGENT_FILE_RULES_CHANGED','规则已在其他窗口更新。请重新打开文件安全后再修改。');
      patch={...patch,agentFileRulesRevision:revision+1};
    }
    const result=await row(tx, [
    'INSERT INTO account_settings (workspace_id, account_id, preferences) VALUES ($1, $2, $3)',
    'ON CONFLICT (workspace_id, account_id) DO UPDATE SET preferences = account_settings.preferences || EXCLUDED.preferences',
    'RETURNING preferences',
    ].join(' '), [...key,patch]);
    const changed=Object.keys(request.body).filter(key=>Object.hasOwn(agentPreferences,key));
    if(changed.length)await auditWorkspaceResource(tx,request,'agent.settings.updated',request.context.accountId,{fields:changed});
    return result;
  }));

  const scopeSchema = choice('personal', 'enterprise');
  registerMemoryChanges(app, db);
  route(app,'DELETE','/v1/memory/personal/all',{tags:memoryTags,summary:'Clear your personal memories in this workspace'},async (request,reply)=>{
    await db.query("DELETE FROM memory_items WHERE workspace_id=$1 AND account_id=$2 AND scope='personal'",
      [request.context.workspaceId,request.context.accountId]);
    reply.code(204).send();
  });
  const memoryFields = 'id, content, scope, revision, created_at AS "createdAt"';
  route(app, 'GET', '/v1/memory', {
    tags: memoryTags, summary: 'Read personal or enterprise memory in the current workspace',
    querystring: object({ scope: scopeSchema, q:text(200), ...page.properties }, ['scope']),
  }, async request => {
    const { workspaceId, accountId } = request.context;
    const { scope } = request.query;
    if (scope === 'enterprise') requireEnterprise(request);
    return { items: await rows(db, 'SELECT ' + memoryFields + " FROM memory_items WHERE workspace_id = $1 AND scope = $3 AND (scope = 'enterprise' OR account_id = $2) " +
      'AND ($6::text IS NULL OR strpos(lower(content),lower($6))>0) ORDER BY created_at DESC,id LIMIT $4 OFFSET $5',
    [workspaceId, accountId, scope, ...paginate(request.query),request.query.q?.trim() || null]) };
  });

  route(app, 'POST', '/v1/memory', {
    tags: memoryTags, summary: 'Store private or enterprise memory',
    body: object({ scope: scopeSchema, content: text(10000), requestId:uuid }, ['scope','content']),
  }, async (request, reply) => {
    const { workspaceId, accountId } = request.context;
    const { scope, content } = request.body;
    if (scope === 'enterprise') {
      requireEnterprise(request);
      requireManager(request);
    }
    if (!content.trim()) throw invalid('Memory cannot be blank');
    const id=request.body.requestId ?? randomUUID();
    return db.transaction(async tx=>{
      if(request.body.requestId){
        const hash=createHash('sha256').update(JSON.stringify([scope,content.trim()])).digest('hex');
        const key=[workspaceId,accountId,id];
        const first=await row(tx,'INSERT INTO agent_memory_requests(workspace_id,account_id,request_id,request_hash) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING request_id',[...key,hash]);
        if(!first){
          const replay=await row(tx,'SELECT request_hash FROM agent_memory_requests WHERE workspace_id=$1 AND account_id=$2 AND request_id=$3',key);
          if(replay.request_hash!==hash)throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Memory operation has changed');
          const existing=await row(tx,'SELECT '+memoryFields+' FROM memory_items WHERE workspace_id=$1 AND account_id=$2 AND id=$3',key);
          if(!existing)throw new ApiError(410,'MEMORY_REMOVED','This memory is no longer present');
          return existing;
        }
      }
      if(request.body.requestId){
        const settings=await row(tx,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2',[workspaceId,accountId]);
        if(settings?.preferences.agentDecision==='read')throw new ApiError(403,'AGENT_READ_ONLY','智能体只读模式禁止保存记忆。');
        if(scope==='personal' && settings?.preferences.cloudMemory===false)throw new ApiError(403,'MEMORY_DISABLED','助理保存个人记忆已在设置中关闭');
      }
      const saved=await row(tx,'INSERT INTO memory_items (id,workspace_id,account_id,scope,content) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING '+memoryFields,
        [id,workspaceId,accountId,scope,content.trim()]);
      if(saved){reply.code(201);return saved;}
      const previous=await row(tx,'SELECT '+memoryFields+' FROM memory_items WHERE id=$1 AND workspace_id=$2 AND account_id=$3',[id,workspaceId,accountId]);
      if(previous?.scope===scope && previous.content===content.trim())return previous;
      throw new ApiError(409,'IDEMPOTENCY_CONFLICT','Memory operation has changed');
    });
  });

  route(app, 'DELETE', '/v1/memory/:id', {
    tags: memoryTags, summary: 'Delete owned memory or manage enterprise memory', params: object({ id: uuid }),
  }, async (request, reply) => {
    const context = request.context;
    const item = await row(db, [
      'DELETE FROM memory_items WHERE workspace_id = $1 AND id = $2',
      "AND ((scope = 'personal' AND account_id = $3) OR (scope = 'enterprise' AND $4::boolean)) RETURNING id",
    ].join(' '), [context.workspaceId, request.params.id, context.accountId, context.kind === 'enterprise' && context.role !== 'member']);
    if (!item) throw notFound('Memory item');
    reply.code(204).send();
  });
}
