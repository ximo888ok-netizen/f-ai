import { path } from './live-ui.js';
import { saveTaskOutput } from './studio-general-device.js';

export function downloadAsset(ctx,id,name,variant='content',options={}) {
  return downloadFile(ctx,'/v1/assets/'+path(id)+'/'+variant,name,options);
}

export async function downloadFile(ctx,url,name,options={}) {
  const getBlob=async()=>(await ctx.api(url,{...options,raw:true})).blob();
  if(ctx.taskOutputFolder)return saveTaskOutput(ctx,ctx.taskOutputFolder,name,getBlob);
  const blob=await getBlob();
  if (!ctx.active()) return;
  const objectUrl=URL.createObjectURL(blob);
  const anchor=document.createElement('a');
  anchor.href=objectUrl;
  anchor.download=name;
  anchor.click();
  setTimeout(()=>URL.revokeObjectURL(objectUrl),3000);
}

const mimeByExtension = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', mp4:'video/mp4', mp3:'audio/mpeg',
  m4a:'audio/mp4', webm:'audio/webm', psd:'application/vnd.adobe.photoshop' };
export async function uploadMedia(ctx, data) {
  const file = data.get('file');
  if (!file.size || file.size > 10 * 1024 * 1024) throw new Error('请选择 10 MiB 以内的文件。');
  const mediaType = mimeByExtension[file.name.split('.').at(-1).toLowerCase()];
  if (!mediaType) throw new Error('支持 PNG、JPEG、MP4、MP3、M4A、WebM 和 PSD。');
  const content = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  const payload = { name: file.name, mediaType, source: data.get('source'), purpose: data.get('purpose'), dataBase64: content };
  if (data.get('consentReference')) payload.consentReference = data.get('consentReference');
  if (data.get('consentExpiresAt')) payload.consentExpiresAt = new Date(data.get('consentExpiresAt')).toISOString();
  return ctx.api('/v1/assets', {method:'POST',body:payload});
}
