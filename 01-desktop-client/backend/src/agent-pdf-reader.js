import { parentPort, workerData } from 'node:worker_threads';
import { getDocumentProxy } from 'unpdf';

async function readPdf(bytes) {
  const pdf=await getDocumentProxy(bytes,{isEvalSupported:false,useWorkerFetch:false,maxImageSize:4_194_304});
  try {
    let text='';
    const pages=Math.min(pdf.numPages,80);
    for(let number=1;number<=pages;number++) {
      const page=await pdf.getPage(number);
      const {items}=await page.getTextContent();
      for(const item of items) {
        if(typeof item.str==='string')text+=item.str+(item.hasEOL?'\n':' ');
        if(text.length>33500)return {text,truncated:true};
      }
      page.cleanup?.();
      text+='\n';
    }
    return {text,truncated:pages<pdf.numPages};
  } finally {await pdf.destroy?.();}
}

try {parentPort.postMessage(await readPdf(workerData));}
catch {parentPort.postMessage({invalid:true});}
