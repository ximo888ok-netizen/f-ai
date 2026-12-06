import { Worker } from 'node:worker_threads';
import { ApiError, invalid, object, route, text } from './http.js';
import { readOffice } from './agent-office-reader.js';
import { row } from './db.js';
import { checkAgentFile, checkAgentText } from './agent-file-policy.js';

const maximumBytes=200*1024;
const maximumChars=32000;
let active=0;

async function readPdf(bytes) {
  if(active>=2)throw new ApiError(503,'AGENT_EXTRACT_BUSY','文件提取正在处理其他请求，请稍后重试。');
  active++;
  let worker,timeout;
  try {
    worker=new Worker(new URL('./agent-pdf-reader.js',import.meta.url),{
      workerData:Uint8Array.from(bytes),resourceLimits:{maxOldGenerationSizeMb:96,maxYoungGenerationSizeMb:16},execArgv:[],
    });
    return await new Promise((resolve,reject)=>{
      timeout=setTimeout(()=>reject(new Error('PDF extraction exceeded its time limit')),7000);
      worker.once('message',result=>result.invalid?reject(new Error('Invalid PDF')):resolve(result));
      worker.once('error',reject);
      worker.once('exit',()=>reject(new Error('PDF extraction stopped')));
    });
  } finally {
    clearTimeout(timeout);
    try {await worker?.terminate();} finally {active--;}
  }
}

export async function extractAgentFile({name,dataBase64}) {
  const extension=name.toLowerCase().match(/\.(pdf|docx|xlsx)$/)?.[1];
  if(!extension)throw invalid('请选择 PDF、DOCX 或 XLSX 文件。');
  const data=Buffer.from(dataBase64,'base64');
  if(!data.length || data.length>maximumBytes || data.toString('base64')!==dataBase64) {
    throw invalid('请选择 200 KB 以内的有效文件。');
  }
  let parsed;
  try {
    if(extension==='pdf' && !data.subarray(0,8).toString('ascii').startsWith('%PDF-'))throw new Error('Invalid PDF header');
    parsed=extension==='pdf'?await readPdf(data):readOffice(data,extension);
  } catch(error) {
    if(error instanceof ApiError)throw error;
    throw invalid('文件读取失败。请核对文件格式、加密状态和大小。');
  }
  const clean=parsed.text.replaceAll('\0','').replace(/\r\n?/g,'\n').trim();
  if(!clean)throw invalid('文件没有可提取的文字。如果是扫描件，可以上传页面图片给视觉模型。');
  const characters=Array.from(clean);
  return {text:characters.slice(0,maximumChars).join(''),truncated:parsed.truncated || characters.length>maximumChars};
}

export function registerAgentFileExtract(app,db) {
  route(app,'POST','/v1/agent/extract',{tags:['Agent conversations'],accountRateLimit:8,
    summary:'Extract bounded text from an uploaded PDF, DOCX or XLSX without storing the original file',
    body:object({name:text(255),dataBase64:text(Math.ceil(maximumBytes/3)*4)}),
    response:{200:object({text:text(maximumChars),truncated:{type:'boolean'}})},
  },async request=>{
    const {workspaceId,accountId}=request.context;
    const settings=await row(db,'SELECT preferences FROM account_settings WHERE workspace_id=$1 AND account_id=$2',[workspaceId,accountId]);
    try{checkAgentFile(settings?.preferences,request.body.name);}
    catch(error){throw new ApiError(403,'AGENT_FILE_DENIED',error.message);}
    const extracted=await extractAgentFile(request.body);
    try{checkAgentText(settings?.preferences,extracted.text);}
    catch(error){throw new ApiError(403,'AGENT_SENSITIVE_CONTENT',error.message);}
    return extracted;
  });
}
