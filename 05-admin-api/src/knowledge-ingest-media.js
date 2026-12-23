import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { createCanvas } from '@napi-rs/canvas';
import { decodeImage } from './raster.js';

function fail(code){ throw Object.assign(new Error(code),{code}); }

function fingerprint(image){
  const ctx=createCanvas(9,8).getContext('2d');
  ctx.fillStyle='#fff';
  ctx.fillRect(0,0,9,8);
  ctx.drawImage(image,0,0,9,8);
  const pixels=ctx.getImageData(0,0,9,8).data;
  const lum=i=>299*pixels[i]+587*pixels[i+1]+114*pixels[i+2];
  let hash=0n;
  for(let y=0;y<8;y++)for(let x=0;x<8;x++){
    const p=(y*9+x)*4;
    hash=(hash<<1n) | (lum(p)>lum(p+4)?1n:0n);
  }
  return hash.toString(16).padStart(16,'0');
}

// Local perceptual similarity only. The hash is not a content identity or product ID.
export async function imageFingerprint(bytes){
  return fingerprint(await decodeImage(bytes));
}

export async function readImage(name,bytes,add){
  const image=await decodeImage(bytes);
  const imageHash=fingerprint(image);
  if(!process.env.FAI_KB_OCR){
    add('图片文件 '+name,{imageHash,ocr:'unavailable'});
    return;
  }
  const scale=Math.min(1,2200/Math.max(image.width,image.height));
  const canvas=createCanvas(Math.max(1,Math.floor(image.width*scale)),Math.max(1,Math.floor(image.height*scale)));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  let text;
  try{
    const {recognize}=await import('./knowledge-tools.js');
    text=await recognize(await canvas.encode('png'));
  }catch{
    add('图片文件 '+name,{imageHash,ocr:'failed'});
    return;
  }
  add(text,{imageHash,ocr:'recognized'});
}

export async function readPdf(bytes,add){
  if(!bytes.subarray(0,8).toString('ascii').startsWith('%PDF-'))fail('INVALID_CONTENT');
  const {getDocumentProxy,renderPageAsImage}=await import('unpdf');
  const pdf=await getDocumentProxy(bytes,{isEvalSupported:false,useWorkerFetch:false,maxImageSize:16_000_000,verbosity:0});
  try{
    if(pdf.numPages>300)fail('PAGE_LIMIT');
    for(let number=1;number<=pdf.numPages;number++){
      const page=await pdf.getPage(number);
      const {items}=await page.getTextContent();
      const text=items.filter(item=>typeof item.str==='string').map(item=>item.str+(item.hasEOL?'\n':' ')).join('').trim();
      if(text)add(text,{page:number});
      else {
        // Blank separator sheets do not require OCR. Image-only pages must not
        // disappear silently when the deployment lacks an OCR engine.
        const ops=await page.getOperatorList();
        if(ops.fnArray.length){
          if(!process.env.FAI_KB_OCR)fail('OCR_UNAVAILABLE');
          const view=page.getViewport({scale:1});
          const longest=Math.max(view.width,view.height);
          if(!Number.isFinite(longest)||longest<=0)fail('INVALID_CONTENT');
          const raster=await renderPageAsImage(pdf,number,{
            scale:Math.min(3,2200/longest),canvasImport:()=>import('@napi-rs/canvas'),
          });
          const {recognize}=await import('./knowledge-tools.js');
          const found=await recognize(Buffer.from(raster));
          add(found,{page:number,ocr:'recognized'});
        }
      }
      page.cleanup?.();
    }
  }finally{await pdf.destroy?.();}
}

// The binary and model are exclusively operator-configured. No uploaded name,
// user path or shell expression is supplied to the local transcription worker.
export async function transcribeWav(bytes,add){
  const executable=process.env.FAI_KB_WHISPER_CPP,model=process.env.FAI_KB_WHISPER_MODEL;
  if(bytes.length<44 || bytes.toString('ascii',0,4)!=='RIFF' || bytes.toString('ascii',8,12)!=='WAVE')fail('INVALID_CONTENT');
  if(!executable||!model||!isAbsolute(executable)||!isAbsolute(model))fail('ASR_UNAVAILABLE');
  const dir=await mkdtemp(join(tmpdir(),'fai-speech-'));
  const audio=join(dir,'input.wav'),output=join(dir,'segments');
  try{
    await writeFile(audio,bytes,{flag:'wx',mode:0o600});
    await promisify(execFile)(executable,['-m',model,'-f',audio,'-l','auto','-t','1','-oj','-of',output],{
      cwd:dir,timeout:75000,killSignal:'SIGKILL',maxBuffer:1024*1024,windowsHide:true,
    });
    if((await stat(output+'.json')).size>4_000_000)fail('TEXT_LIMIT');
    const {transcription}=JSON.parse(await readFile(output+'.json','utf8'));
    if(!Array.isArray(transcription))fail('ASR_FAILED');
    let prior=0;
    for(const {offsets,text} of transcription){
      const startMs=offsets?.from,endMs=offsets?.to;
      if(!Number.isSafeInteger(startMs)||!Number.isSafeInteger(endMs)||startMs<prior||endMs<=startMs||typeof text!=='string')fail('INVALID_TIMELINE');
      prior=startMs;
      add(text,{startMs,endMs});
    }
  }catch{fail('ASR_FAILED');}
  finally{
    await Promise.allSettled([unlink(audio),unlink(output+'.json')]);
    await rmdir(dir);
  }
}
