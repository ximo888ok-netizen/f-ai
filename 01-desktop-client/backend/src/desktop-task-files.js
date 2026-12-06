import { lstat,mkdir,mkdtemp,readFile,readdir,rename,rm,writeFile } from 'node:fs/promises';
import { isAbsolute,join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { row,rows } from './db.js';

const grantFile=/^([a-f0-9-]{36})_([a-f0-9-]{36})_\d{16}_[a-f0-9]{32}\.json$/;
const zeroId='00000000-0000-0000-0000-000000000000';
const extensions={'image/png':'png','image/jpeg':'jpg','video/mp4':'mp4','audio/mpeg':'mp3','audio/mp4':'m4a',
  'audio/webm':'webm','application/vnd.adobe.photoshop':'psd'};

async function progressAt(path,grant) {
  try{return JSON.parse(await readFile(path,'utf8'));}
  catch(error){if(error.code!=='ENOENT')throw error;}
  return {at:new Date(grant.since).toISOString(),id:zeroId,failed:{}};
}

async function writeProgress(path,value) {
  const temp=path+'.'+randomUUID()+'.tmp';
  try{await writeFile(temp,JSON.stringify(value),{flag:'wx'});await rename(temp,path);}
  finally{await rm(temp,{force:true});}
}

async function publishTask(db,grant,task) {
  const target=join(grant.folder,'F-AI-'+task.id);
  try {
    const st=await lstat(target);
    if(!st.isDirectory() || st.isSymbolicLink())throw Error('目标位置已存在。');
    const marker=JSON.parse(await readFile(join(target,'.fai-result.json'),'utf8').catch(()=>{throw Error('目标文件夹已存在。');}));
    if(marker.taskId!==task.id)throw Error('此文件夹属于其他任务。');
    return;
  }catch(error){if(error.code!=='ENOENT')throw error;}
  const temp=await mkdtemp(join(grant.folder,'.fai-result-'));
  try {
    const output=task.result;
    const ids=[...new Set([output?.assetId,...(Array.isArray(output?.files)?output.files.map(f=>f?.assetId):[])].filter(Boolean))];
    const manifest=[];
    for(const id of ids) {
      const asset=await row(db,'SELECT name,media_type,data FROM assets WHERE workspace_id=$1 AND account_id=$2 AND id=$3 AND NOT rights_restricted',
        [grant.workspace,grant.account,id]);
      if(!asset)throw Error('结果素材已移除或受访问限制。');
      // File names from providers must never become paths or executable extensions.
      const name=String(manifest.length+1).padStart(2,'0')+'-'+id+'.'+(extensions[asset.media_type]??'bin');
      await writeFile(join(temp,name),Buffer.from(asset.data),{flag:'wx'});
      manifest.push({file:name,name:asset.name});
    }
    if(typeof output?.text==='string')await writeFile(join(temp,'result.txt'),output.text,{flag:'wx'});
    await writeFile(join(temp,'result.json'),JSON.stringify(output,null,2),{flag:'wx'});
    await writeFile(join(temp,'.fai-result.json'),JSON.stringify({taskId:task.id,files:manifest}),{flag:'wx'});
    await rename(temp,target);
  }finally{await rm(temp,{recursive:true,force:true});}
}

async function processGrant(db,root,entry,end) {
  const path=join(root,'progress',entry.file);
  const grant=entry.data;
  const progress=await progressAt(path,grant);
  const params=[grant.workspace,grant.account,new Date(grant.since),end===undefined?null:new Date(end)];
  const filter=`workspace_id=$1 AND account_id=$2 AND created_at>=$3 AND ($4::timestamptz IS NULL OR created_at<$4)
    AND state='succeeded' AND result IS NOT NULL AND record_deleted_at IS NULL
    AND EXISTS (SELECT 1 FROM memberships WHERE workspace_id=$1 AND account_id=$2 AND state='active')`;
  const next=await rows(db,`SELECT id,updated_at::text AS at FROM tasks WHERE ${filter}
    AND (updated_at,id)>($5::timestamptz,$6::uuid) ORDER BY updated_at,id LIMIT 12`,[...params,progress.at,progress.id]);
  const retry=Object.entries(progress.failed).filter(([,failure])=>failure.after<=Date.now()).slice(0,4).map(([id])=>id);
  const ids=new Set([...retry,...next.map(t=>t.id)]);
  if(!ids.size)return;
  for(const id of ids) {
    try{
      const task=await row(db,`SELECT id,result FROM tasks WHERE ${filter} AND id=$5`,[...params,id]);
      if(task)await publishTask(db,grant,task);
      delete progress.failed[id];
    }catch(error){progress.failed[id]={after:Date.now()+30000,error:String(error.code??error.message).slice(0,160)};}
  }
  if(next.length){progress.at=next.at(-1).at;progress.id=next.at(-1).id;}
  await writeProgress(path,progress);
}

export async function archiveTaskFilesOnce(db,stateDir) {
  const root=join(stateDir,'output-grants');
  let names;
  try{names=await readdir(root);}catch(error){if(error.code==='ENOENT')return;throw error;}
  const scopes=new Map();
  for(const file of names.filter(n=>grantFile.test(n)).sort()) {
    const [,workspace,account]=file.match(grantFile);
    const data=JSON.parse(await readFile(join(root,file),'utf8'));
    if(data.workspace!==workspace || data.account!==account || !Number.isSafeInteger(data.since) ||
      (data.folder!==null && (typeof data.folder!=='string'||!isAbsolute(data.folder))))throw Error('本机任务目录授权文件无效。');
    const key=workspace+'/'+account;
    if(!scopes.has(key))scopes.set(key,[]);
    scopes.get(key).push({file,data});
  }
  if(scopes.size)await mkdir(join(root,'progress'),{recursive:true});
  for(const entries of scopes.values())for(const [i,entry] of entries.entries())
    if(entry.data.folder)await processGrant(db,root,entry,entries[i+1]?.data.since);
}

export function startTaskFileArchive(db,stateDir,paused,logger) {
  let timer,pending,stopped=false;
  function run(){
    pending=(paused?.()?Promise.resolve():archiveTaskFilesOnce(db,stateDir))
      .catch(error=>logger.error({errorCode:error.code??'EXPORT_ERROR'},'Could not process desktop task files'))
      .finally(()=>{if(!stopped)timer=setTimeout(run,5000);});
  }
  run();
  return async()=>{stopped=true;clearTimeout(timer);await pending;};
}
