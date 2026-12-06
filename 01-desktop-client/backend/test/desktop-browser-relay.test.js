import assert from 'node:assert/strict';
import test from 'node:test';
import { startDesktopBrowserRelay } from '../src/desktop-browser-relay.js';

test('desktop pairing is origin-bound, single-use, workspace-scoped, revocable, and limited to three tab commands',async()=>{
  const relay=await startDesktopBrowserRelay();
  try{
    const owner='account/workspace',extension='chrome-extension://'+'a'.repeat(32);
    const pair=await relay.command(owner,'pair');
    const port=pair.code.slice(0,pair.code.indexOf('-')),code=pair.code.slice(port.length+1);
    const request=(path,body,token,origin=extension)=>fetch('http://127.0.0.1:'+port+'/'+path,{
      method:'POST',headers:{origin,'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body),
    });
    assert.equal((await request('pair',{code},null,'https://unauthorized.example')).status,403);
    const accepted=await request('pair',{code});
    assert.equal(accepted.status,200);
    const {token}=await accepted.json();
    assert.equal((await request('pair',{code})).status,403);
    const data={origin:'https://example.test'};
    assert.equal((await request('poll',data,token,'chrome-extension://'+'b'.repeat(32))).status,403);
    const poll=request('poll',data,token);
    const deadline=AbortSignal.timeout(2500);
    while(!(await relay.command(owner,'status')).target){
      deadline.throwIfAborted();
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    await assert.rejects(relay.command('different/workspace','down'));
    await assert.rejects(relay.command(owner,'run-shell'));
    const action=relay.command(owner,'selection');
    const issued=await (await poll).json();
    assert.equal(issued.action,'selection');
    assert.equal((await request('result',{id:'old',text:'old'},token)).status,409);
    assert.equal((await request('result',{id:issued.id,text:'selected'},token)).status,200);
    assert.deepEqual(await action,{text:'selected',origin:data.origin});
    await relay.command(owner,'disconnect');
    assert.equal((await request('poll',data,token)).status,403);
    await assert.rejects(relay.command(owner,'down'));
  }finally{relay.close();}
});
