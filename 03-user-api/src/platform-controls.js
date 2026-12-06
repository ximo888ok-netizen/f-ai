import { isUuid } from './config.js';
import { row, rows } from './db.js';
import { ApiError, array, bool, choice, integer, invalid, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { audit } from './merchant-audit.js';
import { featurePlugins } from './merchant-features.js';

export function platformOperators(value = process.env.FAI_PLATFORM_OPERATOR_IDS ?? '') {
  const ids = value.split(',').map(id => id.trim()).filter(Boolean);
  if (!ids.every(isUuid)) throw new Error('FAI_PLATFORM_OPERATOR_IDS must contain account UUIDs');
  return new Set(ids.map(id => id.toLowerCase()));
}

export function platformOperator(ids) {
  return request => {
    if (!ids.has(request.account.id)) throw new ApiError(403, 'PLATFORM_OPERATOR_REQUIRED', 'Platform operator access required');
    return request.account;
  };
}

const options = {tenant:false,tags:['Platform operations']};
const plugin = choice(...featurePlugins.map(item => item.id));
const revision = integer(0,2147483646);
const result = (id, value) => ({id,enabled:!value.disabled,revision:value.revision});
const recordColumns = 'platform_disabled AS disabled,platform_revision AS revision';
const replayQuery = `SELECT 1 FROM merchant_events
  WHERE workspace_id=$1 AND scope='workspace' AND target_id=$2 AND action='platform.feature-availability'
    AND actor_id=$3 AND detail->>'revision'=$4 AND detail->>'reason'=$5 LIMIT 1`;
const accountType = choice('enterprise','personal','agent');
const quantity = integer(0,2147483647);
const accountRow = object({id:uuid,displayName:text(100),type:accountType,createdAt:{type:'string',format:'date-time'},
  activeWorkspaces:quantity,suspendedWorkspaces:quantity});
const accountQuery = `WITH selected AS (
  SELECT id,display_name AS "displayName",account_type AS type,created_at AS "createdAt" FROM accounts
  WHERE ($1::text IS NULL OR id::text=$1 OR lower(email)=$1 OR strpos(lower(display_name),$1)>0)
    AND ($2::text IS NULL OR account_type=$2)
  ORDER BY created_at DESC,id DESC LIMIT $3 OFFSET $4
) SELECT selected.*, counts.* FROM selected CROSS JOIN LATERAL (
  SELECT count(*) FILTER(WHERE state='active')::int AS "activeWorkspaces",
    count(*) FILTER(WHERE state='suspended')::int AS "suspendedWorkspaces"
  FROM memberships WHERE account_id=selected.id
) counts ORDER BY "createdAt" DESC,id DESC`;

async function changeAvailability(tx, request, operator, workspaceId, reason) {
  const {id} = request.params;
  const {enabled,revision} = request.body;
  const key = [workspaceId,id];
  await tx.query('INSERT INTO plugin_settings(workspace_id,plugin_id,enabled) VALUES($1,$2,true) ON CONFLICT DO NOTHING',key);
  const current = await row(tx,'SELECT '+recordColumns+' FROM plugin_settings WHERE workspace_id=$1 AND plugin_id=$2 FOR UPDATE',key);
  if (current.revision !== revision) {
    if (current.revision === revision+1 && current.disabled === !enabled &&
      await row(tx,replayQuery,[...key,operator.id,String(current.revision),reason])) return result(id,current);
    throw new ApiError(409,'PLATFORM_POLICY_CHANGED','The platform policy changed. Reload the workspace.');
  }
  if (current.disabled === !enabled) return result(id,current);
  const saved = await row(tx,'UPDATE plugin_settings SET platform_disabled=$3,platform_revision=platform_revision+1 '+
    'WHERE workspace_id=$1 AND plugin_id=$2 RETURNING '+recordColumns,[...key,!enabled]);
  await audit(tx,{id:request.id,context:{workspaceId,accountId:operator.id}},'workspace','platform.feature-availability',id,
    {reason,enabled,revision:saved.revision});
  return result(id,saved);
}

export function registerPlatformControls(app,{control,router,requireOperator}) {
  route(app,'GET','/v1/platform/context',{...options,summary:'Read the authenticated platform operator identity',
    response:{200:object({account:object({id:uuid,displayName:text(100)}),role:choice('platform_operator')})}},request=>{
    const {id,displayName} = requireOperator(request);
    return {account:{id,displayName},role:'platform_operator'};
  });
  route(app,'GET','/v1/platform/accounts',{...options,summary:'Search the platform account directory',
    querystring:object({...page.properties,query:text(254),type:accountType},[]),
    response:{200:object({items:array(accountRow,100),hasMore:bool})}},async request=>{
    requireOperator(request);
    const [limit,offset]=paginate(request.query);
    const items=await rows(control,accountQuery,[request.query.query?.trim().toLowerCase() || null,
      request.query.type ?? null,limit+1,offset]);
    return {items:items.slice(0,limit),hasMore:items.length>limit};
  });
  route(app,'PUT','/v1/platform/customers/:workspaceId/features/:id',{...options,summary:'Change a platform feature override',
    params:object({workspaceId:uuid,id:plugin}),body:object({enabled:bool,revision,reason:text(500)}),
    response:{200:object({id:plugin,enabled:bool,revision:integer(0,2147483647)})}},async request=>{
    const operator = requireOperator(request);
    const workspaceId = request.params.workspaceId.toLowerCase();
    const reason = request.body.reason.trim();
    if (!reason) throw invalid('Explain the platform change');
    if (!await row(control,'SELECT 1 FROM workspaces WHERE id=$1',[workspaceId])) throw notFound('Workspace');
    const db = await router.forWorkspace(workspaceId);
    return db.transaction(tx=>changeAvailability(tx,request,operator,workspaceId,reason));
  });
}
