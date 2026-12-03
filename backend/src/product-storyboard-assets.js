import { randomUUID } from 'node:crypto';
import { rows } from './db.js';
import { ApiError, invalid, notFound } from './http.js';
import { requireAssetCapacity, validMedia } from './assets.js';
import { matrix } from './product-storyboard-contract.js';
import { storyboardSourcesAvailable } from './asset-provenance.js';

const types={image:['image/png','image/jpeg'],clip:['video/mp4'],voice:['audio/mpeg','audio/mp4','audio/webm']};
const limit=64*1024*1024;
const scope=`workspace_id=$1 AND account_id=$2 AND NOT rights_restricted
  AND (consent_expires_at IS NULL OR consent_expires_at>clock_timestamp()) AND ${storyboardSourcesAvailable('assets')}`;

// Portable storyboard files can refer to images by filename; prefer UUIDs when two files have the same name.
export async function resolveImages(db,key,product) {
  const missing=product.assets.filter(asset=>!asset.id);
  if (missing.length) {
    const available=await rows(db,`SELECT id,name FROM assets WHERE ${scope}
      AND name=ANY($3::text[]) AND media_type=ANY($4::text[])`,[...key.slice(0,2),missing.map(a=>a.name),types.image]);
    for(const asset of missing) {
      const matches=available.filter(candidate=>candidate.name===asset.name);
      if (!matches.length) throw notFound('商品图片');
      if (matches.length!==1) throw invalid('素材文件重名，请指定素材 UUID。');
      asset.id=matches[0].id;
    }
  }
  if (new Set(product.assets.map(a=>a.id)).size!==product.assets.length) throw invalid('商品素材清单不能重复引用同一文件。');
}

export async function checkAssets(db,key,product,shots=[], {withBytes=false,lock=false}={}) {
  const refs=new Map(product.assets.map(asset=>[asset.id,'image']));
  for(const shot of shots) {
    for(const [id,kind] of [[shot.videoAssetId,'clip'],[shot.audioAssetId,'voice']]) {
      if (!id) continue;
      if (refs.has(id) && refs.get(id)!==kind) throw invalid('同一素材不能同时作为不同媒体类型使用。');
      refs.set(id,kind);
    }
  }
  const args=[...key.slice(0,2),[...refs.keys()]];
  const predicate=`FROM assets WHERE ${scope} AND id=ANY($3::uuid[]) ORDER BY id`;
  const available=await rows(db,`SELECT id,media_type,storyboard_source_ids,octet_length(data) AS size ${predicate} ${lock?'FOR SHARE':''}`,args);
  if (available.length!==refs.size) throw notFound('可用的分镜素材');
  if (available.some(a=>!types[refs.get(a.id)].includes(a.media_type))) throw invalid('图片须为 JPEG/PNG，视频须为 MP4，音轨须为 MP3/M4A/WebM。');
  if (available.some(a=>a.size>10*1024*1024) || available.reduce((sum,a)=>sum+a.size,0)>limit) {
    throw new ApiError(413,'STORYBOARD_ASSET_LIMIT','每份输入素材须在 10 MiB 以内，去重总量须在 64 MiB 以内。');
  }
  if (!withBytes) return [...new Set(available.flatMap(a=>[a.id,...a.storyboard_source_ids]))];
  const used=[...new Set(shots.flatMap(s=>[s.assetId,s.videoAssetId,s.audioAssetId]).filter(Boolean))];
  const files=await rows(db,'SELECT id,media_type,data '+predicate,[...key.slice(0,2),used]);
  if (files.length!==used.length) throw notFound('可用的分镜素材');
  const byId=new Map(files.map(asset=>[asset.id,{mediaType:asset.media_type,bytes:Buffer.from(asset.data)}]));
  return shots.map(shot=>{
    const clip=byId.get(shot.videoAssetId);
    const voice=byId.get(shot.audioAssetId);
    return {...shot,kind:shot.beat,durationMs:shot.dur*1000,caption:shot.subtitle,bytes:byId.get(shot.assetId).bytes,
      ...(clip ? {clip:clip.bytes} : {}),...(voice ? {voice} : {})};
  });
}

export async function deliveryStatus(db,key,delivery) {
  const ids=delivery.outputs.map(output=>output.assetId);
  const files=await rows(db,`SELECT id,NOT rights_restricted AND media_type='video/mp4' AND
    (consent_expires_at IS NULL OR consent_expires_at>clock_timestamp()) AND ${storyboardSourcesAvailable('assets')} AS allowed
    FROM assets WHERE workspace_id=$1 AND account_id=$2 AND id=ANY($3::uuid[])`,[...key.slice(0,2),ids]);
  const blocked=files.some(file=>!file.allowed);
  return {ready:!blocked && files.length===ids.length,blocked,available:new Set(files.filter(f=>f.allowed).map(f=>f.id))};
}

export async function storeOutputs(tx,key,saved,rendered,sourceIds,retained=[]) {
  const sources=matrix.map(({ratio,w,h})=>rendered?.outputs?.find(file=>file.ratio===ratio && file.width===w && file.height===h));
  if (!rendered?.meta || sources.some(file=>!Buffer.isBuffer(file?.bytes) || !validMedia(file.bytes,'video/mp4'))) {
    throw new ApiError(502,'STORYBOARD_OUTPUT_INVALID','合成没有产生完整的三版 MP4 及交付元数据。');
  }
  const previous=new Map(retained.map(file=>[file.ratio,file]));
  await requireAssetCapacity(tx,key[0],key[1],sources.reduce((sum,file)=>sum+(previous.has(file.ratio)?0:file.bytes.length),0));
  const outputs=[];
  for(const {ratio,width,height,bytes} of sources) {
    if (previous.has(ratio)) {outputs.push(previous.get(ratio));continue;}
    const assetId=randomUUID();
    const name=saved.title+'-'+ratio.replace(':','x')+'-r'+saved.revision+'.mp4';
    await tx.query(`INSERT INTO assets(id,workspace_id,account_id,name,media_type,source,purpose,data,derived_ai,storyboard_source_ids)
      VALUES($1,$2,$3,$4,'video/mp4','storyboard/v1','video.export',$5,true,$6::uuid[])`,[assetId,key[0],key[1],name,bytes,sourceIds]);
    outputs.push({ratio,width,height,assetId,downloadUrl:'/v1/assets/'+assetId+'/content'});
  }
  return outputs;
}
