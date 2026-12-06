import { randomUUID } from 'node:crypto';
import { row } from './db.js';
import { ApiError, invalid, notFound, object, route, uuid } from './http.js';
import { merchantModelTransport } from './merchant-model-transport.js';
import { mediaUrl, requestUpstream } from './model-http.js';
import { validMedia } from './assets.js';
import { decodeImage } from './raster.js';

export function registerTaskImageAsset(app,db){
  route(app,'POST','/v1/tasks/:id/image-asset',{tags:['Tasks'],params:object({id:uuid}),accountRateLimit:20,
    summary:'Save the authenticated member’s completed generated image as a reusable asset'},async request=>{
    const key=[request.context.workspaceId,request.context.accountId,request.params.id];
    async function read(connection,lock=''){
      const task=await row(connection,'SELECT result,provider_id FROM tasks WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND capability_id=\'image.main-image\' AND state=\'succeeded\''+lock,key);
      if(!task || task.result?.type!=='image')throw notFound('Generated image');
      if(task.result.assetId){
        const asset=await row(connection,'SELECT id FROM assets WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND NOT rights_restricted',[...key.slice(0,2),task.result.assetId]);
        if(!asset)throw notFound('Asset');
      }
      return task;
    }
    const task=await read(db);
    if(task.result.assetId)return task.result;
    let bytes,mediaType;
    try{
      const url=new URL(mediaUrl(task.result.url));
      const transport=merchantModelTransport(url.origin);
      bytes=await requestUpstream(url,{headers:{},fetcher:transport.fetcher,repeatable:true,binary:true,maxBytes:10*1024*1024,timeout:30000});
      mediaType=['image/png','image/jpeg'].find(type=>validMedia(bytes,type));
      if(!mediaType)throw invalid('Unsupported image');
      await decodeImage(bytes);
    }catch{throw new ApiError(422,'IMAGE_ARCHIVE_FAILED','无法将供应商图片保存为素材，可重试保存原任务的图片。');}
    return db.transaction(async tx=>{
      const current=await read(tx,' FOR UPDATE');
      if(current.result.assetId)return current.result;
      const assetId=randomUUID(),name=key[2]+(mediaType==='image/png'?'.png':'.jpg');
      await tx.query('INSERT INTO assets (id,workspace_id,account_id,name,media_type,source,purpose,data) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [assetId,key[0],key[1],name,mediaType,current.provider_id,'image.main-image',bytes]);
      const result={...current.result,assetId,mediaType};
      await tx.query('UPDATE tasks SET result=$4::jsonb WHERE workspace_id=$1 AND account_id=$2 AND id=$3',[...key,JSON.stringify(result)]);
      return result;
    });
  });
}
