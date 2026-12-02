import { modelAlias } from './catalog.js';
import { row } from './db.js';
import { ApiError, integer, notFound, object, route, text } from './http.js';
import { audit } from './merchant-audit.js';
import { lockModelAliases } from './merchant-model-locks.js';
import { replaceSealedCredential } from './merchant-models.js';
import { voiceModelFields } from './voice-turn.js';

const revision = integer(1,2147483646);
const voiceModels = voiceModelFields.map(field => "input->'parameters'->>'" + field + "'").join(',');
const changed = () => new ApiError(409,'MODEL_CREDENTIAL_CHANGED','模型凭据版本已变更，请重新核对。');

export function registerMerchantModelCredentials(app, db, providers) {
  route(app,'PATCH','/v1/merchant/models/:id/credentials',{
    manager:true, enterprise:true, tags:['Merchant models'], summary:'Rotate a disabled workspace-owned model credential',
    description:'Enterprise owner only. Use credentialRevision from the connections directory. A 409 response reports MODEL_DISABLE_REQUIRED, MODEL_IN_USE or MODEL_CREDENTIAL_CHANGED. Success invalidates the last check and keeps the connection disabled.',
    params:object({id:modelAlias}),
    body:object({revision,apiKey:{...text(8192),pattern:'^[!-~]+$',writeOnly:true}}),
    response:{200:object({id:modelAlias,revision:integer(1,2147483647),updatedAt:{type:'string',format:'date-time'}})},
  }, request => {
    if (request.context.role !== 'owner') throw new ApiError(403,'FORBIDDEN','仅企业所有者可轮换模型凭据。');
    const workspace = request.context.workspaceId;
    const {id} = request.params;
    return db.transaction(async tx => {
      await lockModelAliases(tx,workspace,[id]);
      const params = [workspace,id];
      const model = await row(tx,`SELECT m.id,m.protocol,m.model,m.base_url AS "baseUrl",m.sealed_key AS "sealedKey",m.credential_revision AS revision,c.enabled
        FROM merchant_models m JOIN merchant_connections c ON c.workspace_id=m.workspace_id AND c.kind='model' AND c.connector_id=m.id
        WHERE m.workspace_id=$1 AND m.id=$2 FOR UPDATE OF m,c`,params);
      if (!model || providers.has('model:'+id)) throw notFound('Workspace model');
      if (model.revision !== request.body.revision) throw changed();
      if (model.enabled) throw new ApiError(409,'MODEL_DISABLE_REQUIRED','请先停用模型再轮换凭据。');
      const task = await row(tx,`SELECT 1 FROM tasks WHERE workspace_id=$1 AND state IN ('queued','running')
        AND (provider_id='model:' || $2 OR (capability_id='model.voice-turn' AND $2 IN (${voiceModels}))) LIMIT 1`,params);
      if (task) throw new ApiError(409,'MODEL_IN_USE','仍有任务依赖此模型，请等待完成或取消排队任务。');
      const sealed = replaceSealedCredential(workspace,model,request.body.apiKey);
      const result = await row(tx,`UPDATE merchant_models SET sealed_key=$3,credential_revision=credential_revision+1,
        credentials_updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2
        RETURNING id,credential_revision AS revision,credentials_updated_at AS "updatedAt"`,[...params,sealed]);
      await tx.query(`UPDATE merchant_connections SET check_state='unverified',checked_at=NULL,revision=revision+1
        WHERE workspace_id=$1 AND kind='model' AND connector_id=$2`,params);
      await audit(tx,request,'workspace','model.credentials-rotated','model:'+id,{revision:result.revision});
      return result;
    });
  });
}
