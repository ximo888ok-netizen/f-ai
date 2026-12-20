import { randomUUID } from 'node:crypto';
import { row } from './db.js';
import { ApiError } from './http.js';
import { auditWorkspaceResource } from './merchant-audit.js';
import { requireFeature } from './merchant-features.js';
import { checkAssets } from './product-storyboard-assets.js';
import { lockStoryboardRender, publishStoryboard } from './product-storyboards.js';
import { catalogDigest, reviewStoryboard, verifyBatchDelivery } from './enterprise-video-quality.js';

const maxAttempts = 3;
const itemKey = 'workspace_id=$1 AND account_id=$2 AND batch_id=$3 AND position=$4';
const leased = itemKey+" AND state='running' AND lease_id=$5 AND lease_until>clock_timestamp()";
const keyOf = job => [job.workspace_id,job.account_id,job.batch_id,job.position];
const retryable = new Set(['VIDEO_LEASE_EXPIRED','VIDEO_EXPORT_BUSY','VIDEO_EXPORT_TIMEOUT',
  'VIDEO_EXPORT_UNAVAILABLE','STORYBOARD_RENDERING','VIDEO_RETRY_DATABASE']);
const transientDatabase = new Set(['40001','40P01','55P03','57014','ECONNRESET','ETIMEDOUT']);

export async function requireVideoMember(db,owner,lock=false) {
  const scope = await row(db,`SELECT w.kind,m.state,m.role,c.active,c.default_unlocked
    FROM workspaces w JOIN memberships m ON w.id=m.workspace_id JOIN cloud_plugin_catalog c ON c.id='video'
    WHERE w.id=$1 AND m.account_id=$2${lock?' FOR SHARE OF m,c':''}`,owner);
  if (scope?.state!=='active') throw new ApiError(403,'MEMBERSHIP_REVOKED','账号不再属于当前工作区。');
  const grant = await row(db,`SELECT unlocked FROM account_plugin_entitlements WHERE account_id=$1 AND plugin_id='video'${lock?' FOR SHARE':''}`,[owner[1]]);
  if (!scope.active || !(grant?.unlocked ?? scope.default_unlocked)) throw new ApiError(403,'PLUGIN_LOCKED','当前账号未获视频权限。');
  return {workspaceId:owner[0],accountId:owner[1],kind:scope.kind,role:scope.role};
}

function auditJob(tx,job,state,code=null) {
  const context = {workspaceId:job.workspace_id,accountId:job.account_id,kind:job.kind};
  return auditWorkspaceResource(tx,{context,id:job.lease_id},'video.item-'+state,job.batch_id,
    {position:job.position,attempt:job.attempts,errorCode:code});
}

async function claim(db) {
  return db.transaction(async tx=>{
    const job = await row(tx,`SELECT i.*,w.kind FROM product_video_batch_items i JOIN workspaces w ON w.id=i.workspace_id
      WHERE ((i.state='queued' AND i.available_at<=now()) OR (i.state='running' AND i.lease_until<=now()))
      AND NOT EXISTS (SELECT 1 FROM workspace_database_routes r WHERE r.workspace_id=i.workspace_id)
      ORDER BY i.available_at,i.batch_id,i.position LIMIT 1 FOR UPDATE OF i SKIP LOCKED`);
    if (!job) return null;
    if (job.attempts>=maxAttempts) {
      await tx.query(`UPDATE product_video_batch_items SET state='failed',error_code='VIDEO_LEASE_EXPIRED',
        lease_id=NULL,lease_until=NULL,updated_at=now() WHERE ${itemKey}`,keyOf(job));
      await auditJob(tx,job,'failed','VIDEO_LEASE_EXPIRED');
      return {expired:true};
    }
    if (job.state==='running') await auditJob(tx,job,'interrupted','VIDEO_LEASE_EXPIRED');
    const claimed = await row(tx,`UPDATE product_video_batch_items SET state='running',attempts=attempts+1,
      lease_id=$5,lease_until=now()+interval '6 minutes',error_code=NULL,updated_at=now() WHERE ${itemKey} RETURNING *`,
    [...keyOf(job),randomUUID()]);
    return {...claimed,kind:job.kind};
  });
}

async function failed(db,job,error) {
  const code = transientDatabase.has(error?.code) ? 'VIDEO_RETRY_DATABASE'
    : error instanceof ApiError && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : 'VIDEO_RENDER_FAILED';
  const retry = retryable.has(code) && job.attempts<maxAttempts;
  const state = retry ? 'queued' : 'failed';
  await db.transaction(async tx=>{
    const updated = await row(tx,`UPDATE product_video_batch_items SET state=$6,error_code=$7,lease_id=NULL,
      lease_until=NULL,available_at=now()+$8::int * interval '1 second',updated_at=now() WHERE ${leased}
      AND NOT EXISTS (SELECT 1 FROM workspace_database_routes r WHERE r.workspace_id=$1) RETURNING position`,
    [...keyOf(job),job.lease_id,state,code,retry ? 15*2**(job.attempts-1) : 0]);
    if (updated) await auditJob(tx,job,state,code);
  });
}

async function render(videoDelivery,frames,product,timeoutMs) {
  if (!videoDelivery?.productStoryboard) throw new ApiError(503,'VIDEO_EXPORT_UNAVAILABLE','当前部署没有配置视频合成。');
  const abort = new AbortController();
  let timer;
  try {
    const deadline = new Promise((_,reject)=>{
      timer = setTimeout(()=>{
        const error = new ApiError(503,'VIDEO_EXPORT_TIMEOUT','批量视频合成超时。');
        abort.abort(error);
        reject(error);
      },timeoutMs);
    });
    return await Promise.race([videoDelivery.productStoryboard({shots:frames,product,signal:abort.signal}),deadline]);
  } finally { clearTimeout(timer); }
}

const changed = () => new ApiError(409,'VIDEO_REVIEW_CHANGED','分镜或商品资料已更改，请重新预检。');

async function processJob(db,identityDb,job,videoDelivery,timeoutMs) {
  const owner = [job.workspace_id,job.account_id];
  const key = [...owner,job.storyboard_id];
  const item = {storyboardId:job.storyboard_id,revision:job.revision,productId:job.product_id,sku:job.sku};
  const context = await requireVideoMember(identityDb,owner);
  await requireFeature(db,context,'video','video.export');
  const {saved,hash,catalogHash,ready,report} = await reviewStoryboard(db,owner,item);
  if (hash!==job.review_hash || !report.passed) throw changed();
  const {shots,product} = saved.storyboard;
  // Local encode only. Do not submit paid generation tasks here, even on lease recovery.
  // No database transaction is held while FFmpeg is running.
  let rendered;
  if (!ready) {
    const frames = await checkAssets(db,key,product,shots,{withBytes:true});
    rendered = await render(videoDelivery,frames,product,timeoutMs);
  }
  verifyBatchDelivery(rendered?.meta ?? saved.delivery?.meta,saved.storyboard);
  const leaseKey = [...keyOf(job),job.lease_id];
  async function publish(tx) {
    const held = await row(tx,`SELECT 1 FROM product_video_batch_items WHERE ${leased} FOR UPDATE`,leaseKey);
    if (!held) return;
    await lockStoryboardRender(tx,key);
    if ((await catalogDigest(tx,owner[0],item,true)).hash!==catalogHash) throw changed();
    const delivery = await publishStoryboard(tx,key,context,saved,rendered);
    verifyBatchDelivery(delivery.meta,saved.storyboard);
    const accepted = await row(tx,`UPDATE product_video_batch_items SET state='succeeded',outputs=$6::jsonb,
      updated_at=now(),lease_id=NULL,lease_until=NULL WHERE ${leased} RETURNING position`,
    [...leaseKey,JSON.stringify(delivery.outputs)]);
    if (!accepted) throw new ApiError(409,'VIDEO_LEASE_EXPIRED','合成租约过期。');
    await auditJob(tx,job,'succeeded');
  }
  // Keep membership eligibility locked until the actual tenant write commits.
  await identityDb.transaction(async identity=>{
    await requireVideoMember(identity,owner,true);
    const route = await row(identity,'SELECT state,binding_id FROM workspace_database_routes WHERE workspace_id=$1 FOR SHARE',[owner[0]]);
    if (db===identityDb) {
      if (!route) return publish(identity);
      return;
    }
    if (route?.state!=='active') return;
    await db.transaction(async tx=>{
      const target = await row(tx,`SELECT 1 FROM dedicated_database_identity WHERE singleton=true
        AND workspace_id=$1 AND binding_id=$2 FOR SHARE`,[owner[0],route.binding_id]);
      if (target) await publish(tx);
    });
  });
}

export async function dispatchVideoBatch({db,identityDb=db,videoDelivery,timeoutMs=270000}) {
  const job = await claim(db);
  if (!job) return false;
  if (!job.expired) {
    try { await processJob(db,identityDb,job,videoDelivery,timeoutMs); }
    catch (error) { await failed(db,job,error); }
  }
  return true;
}
