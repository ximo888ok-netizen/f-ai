import { modelAlias } from './catalog.js';
import { row, rows } from './db.js';
import { array, bool, choice, integer, notFound, object, page, paginate, route, text, uuid } from './http.js';
import { featurePlugins } from './merchant-features.js';
import { withMerchantModels } from './merchant-models.js';

const options = {tenant:false,tags:['Platform operations']};
const count = integer(0,2147483647);
const nullable = schema => ({anyOf:[schema,{type:'null'}]});
const string = {type:'string'};
const credit = {type:'string',pattern:'^[0-9]+$'};
const kind = choice('enterprise','personal','agent');
const storage = choice('shared','dedicated');
const workspaceSummary = object({id:uuid,name:string,kind,createdAt:{type:'string',format:'date-time'},storage});
const databaseSummary = object({mode:storage,state:choice('ready','preparing','unavailable')});
const memberSummary = object({active:count,suspended:count});
const walletSummary = object({balance:credit,reserved:credit,available:credit});
const featureSummary = object({id:choice(...featurePlugins.map(plugin=>plugin.id)),name:string,enabled:bool,revision:count,
  mode:choice('all','trial'),version:string,trialCount:count,platformDisabled:bool,localEnabled:bool});
const modelSummary = object({id:modelAlias,name:string,kind:string,enabled:bool});
const validAlias = new RegExp(modelAlias.pattern);
const customers = '/v1/platform/customers';
const workspaceColumns = `w.id,w.name,w.kind,w.created_at AS "createdAt",
  CASE WHEN r.workspace_id IS NULL THEN 'shared' ELSE 'dedicated' END AS storage`;
const workspaceDirectory = 'FROM workspaces w LEFT JOIN workspace_database_routes r ON r.workspace_id=w.id';

async function readFeatures(db, workspaceId) {
  const settings = await rows(db, `SELECT s.plugin_id AS id,s.enabled AS "localEnabled",
      s.platform_disabled AS "platformDisabled",s.platform_revision AS revision,s.release_mode AS mode,
      COALESCE(s.release_version,'builtin') AS version,
      (SELECT count(*)::int FROM merchant_plugin_members m WHERE m.workspace_id=s.workspace_id AND m.plugin_id=s.plugin_id) AS "trialCount"
    FROM plugin_settings s WHERE s.workspace_id=$1`, [workspaceId]);
  const byId = new Map(settings.map(setting=>[setting.id,setting]));
  return featurePlugins.map(plugin=>{
    const {localEnabled=true,platformDisabled=false,revision=0,mode='all',version='builtin',trialCount=0} = byId.get(plugin.id) ?? {};
    return {...plugin,enabled:localEnabled && !platformDisabled,revision,mode,version,trialCount,platformDisabled,localEnabled};
  });
}

async function readModels(db, workspaceId, providers) {
  const unavailable = [];
  const [configured, disabled] = await Promise.all([
    withMerchantModels(db,workspaceId,providers,unavailable),
    rows(db, `SELECT connector_id AS id FROM merchant_connections
      WHERE workspace_id=$1 AND kind='model' AND NOT enabled`, [workspaceId]),
  ]);
  const disabledIds = new Set(disabled.map(item=>item.id));
  const items = [];
  const gateway = configured.get('gateway');
  if (gateway && (!gateway.availableIn || gateway.availableIn(workspaceId))) {
    items.push({id:'gateway',name:'工作区网关',kind:'gateway',enabled:true});
  }
  for (const provider of configured.values()) {
    if (provider.info && (!provider.availableIn || provider.availableIn(workspaceId))) {
      const {id,name,kind} = provider.info;
      if (typeof id === 'string' && validAlias.test(id)) items.push({id,name:name ?? id,kind,enabled:!disabledIds.has(id)});
    }
  }
  for (const {id,name,modelKind} of unavailable) {
    if (validAlias.test(id)) items.push({id,name,kind:modelKind ?? 'unknown',enabled:false});
  }
  return items.sort((a,b)=>a.id.localeCompare(b.id,'en'));
}

async function readDetail(db, workspaceId, providers, voiceBinding) {
  const [members,wallet,features,models] = await Promise.all([
    row(db, `SELECT count(*) FILTER (WHERE state='active')::int AS active,
      count(*) FILTER (WHERE state='suspended')::int AS suspended FROM memberships WHERE workspace_id=$1`, [workspaceId]),
    row(db, `SELECT COALESCE(sum(balance),0)::text AS balance,COALESCE(sum(reserved),0)::text AS reserved,
      COALESCE(sum(balance-reserved),0)::text AS available FROM wallets WHERE workspace_id=$1`, [workspaceId]),
    readFeatures(db,workspaceId),
    readModels(db,workspaceId,providers),
  ]);
  if (voiceBinding) {
    models.push({id:'realtime-voice',name:voiceBinding.model,kind:'realtime',enabled:features.find(item=>item.id==='models').enabled});
  }
  return {members,wallet,features,models};
}

export function registerPlatformDirectory(app,{control,router,requireOperator,providers,realtimeVoice}) {
  route(app,'GET','/v1/platform/overview',{...options,summary:'Count accounts and workspaces across the platform',
    response:{200:object({accounts:count,workspaces:count,enterprises:count,personal:count,agents:count,dedicated:count})}},request=>{
    requireOperator(request);
    return row(control, `SELECT (SELECT count(*)::int FROM accounts) AS accounts,count(*)::int AS workspaces,
      count(*) FILTER (WHERE w.kind='enterprise')::int AS enterprises,
      count(*) FILTER (WHERE w.kind='personal')::int AS personal,
      count(*) FILTER (WHERE w.kind='agent')::int AS agents,
      (SELECT count(*)::int FROM workspace_database_routes) AS dedicated FROM workspaces w`);
  });

  route(app,'GET',customers,{...options,summary:'Search the platform workspace directory',
    querystring:object({...page.properties,query:text(120,0),kind},[]),
    response:{200:object({items:array(workspaceSummary,100),hasMore:bool})}},async request=>{
    requireOperator(request);
    const [limit,offset] = paginate(request.query);
    const query = request.query.query?.trim() ?? '';
    const items = await rows(control, `SELECT ${workspaceColumns} ${workspaceDirectory}
      WHERE ($1::text IS NULL OR w.kind=$1) AND ($2::text='' OR strpos(lower(w.name),lower($2))>0 OR strpos(w.id::text,lower($2))>0)
      ORDER BY w.created_at DESC,w.id DESC LIMIT $3 OFFSET $4`, [request.query.kind ?? null,query,limit+1,offset]);
    return {items:items.slice(0,limit),hasMore:items.length>limit};
  });

  route(app,'GET',customers+'/:workspaceId',{...options,summary:'Read workspace operating data from its assigned database',
    params:object({workspaceId:uuid}),response:{200:object({workspace:workspaceSummary,database:databaseSummary,
      members:nullable(memberSummary),wallet:nullable(walletSummary),features:nullable(array(featureSummary,featurePlugins.length)),
      models:nullable({type:'array',items:modelSummary})})}},async request=>{
    requireOperator(request);
    const workspaceId = request.params.workspaceId.toLowerCase();
    const record = await row(control, `SELECT ${workspaceColumns},r.state AS "bindingState" ${workspaceDirectory} WHERE w.id=$1`, [workspaceId]);
    if (!record) throw notFound('Workspace');
    const {bindingState,...workspace} = record;
    let state = bindingState === 'preparing' ? 'preparing' : 'unavailable';
    let detail = {members:null,wallet:null,features:null,models:null};
    if (state !== 'preparing') {
      try {
        const db = await router.forWorkspace(workspaceId);
        workspace.storage = db === control ? 'shared' : 'dedicated';
        detail = await readDetail(db,workspaceId,providers,realtimeVoice.get(workspaceId));
        state = 'ready';
      } catch (error) {
        request.log.warn({workspaceId,errorCode:error.code}, 'Platform workspace data unavailable');
      }
    }
    return {workspace,database:{mode:workspace.storage,state},...detail};
  });
}
