import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const extensionOrigin=/^chrome-extension:\/\/[a-p]{32}$/;
const actions=new Set(['up','down','selection']);
const secret=()=>randomBytes(24).toString('base64url');
const same=(a,b)=>typeof a==='string' && typeof b==='string' && a.length===b.length &&
  Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));

export async function startDesktopBrowserRelay(){
  let owner,code,codeUntil=0,token,origin,expires=0,pending,poll,lastSeen=0,target='';
  function send(res,status,data){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));}
  function replyPoll(data){
    if(!poll)return;
    const waiter=poll;poll=null;clearTimeout(waiter.timer);
    if(!waiter.res.destroyed)send(waiter.res,200,data);
  }
  function finish(error,result){
    if(!pending)return;
    const request=pending;pending=null;clearTimeout(request.timer);
    if(error)request.reject(Error(error));else request.resolve(result);
  }
  function reset(){
    token=code=origin=owner=null;target='';expires=codeUntil=lastSeen=0;
    replyPoll({disconnected:true});finish('浏览器连接已断开。');
  }
  function dispatch(){
    if(poll && pending && !pending.sent){
      pending.sent=true;replyPoll({id:pending.id,action:pending.action});
    }
  }
  const server=createServer({maxHeaderSize:4096,requestTimeout:20000,headersTimeout:5000},async(req,res)=>{
    try{
      const remote=req.headers.origin??'';
      if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!=='127.0.0.1:'+server.address().port||
          !extensionOrigin.test(remote)||req.method!=='POST'||req.headers['content-type']!=='application/json')return send(res,403,{});
      let size=0;const chunks=[];
      for await(const chunk of req){size+=chunk.length;if(size>32768)return send(res,413,{});chunks.push(chunk);}
      const data=JSON.parse(Buffer.concat(chunks).toString());
      if(req.url==='/pair'){
        if(!code || Date.now()>codeUntil || !same(data.code,code))return send(res,403,{});
        code=null;token=secret();origin=remote;expires=Date.now()+3600000;
        return send(res,200,{token,expires});
      }
      if(!token || remote!==origin || Date.now()>expires || !same(req.headers.authorization,'Bearer '+token))return send(res,403,{});
      if(req.url==='/disconnect'){reset();return send(res,200,{});}
      if(req.url==='/poll'){
        const page=new URL(data.origin);
        if(!['https:','http:'].includes(page.protocol)||page.origin!==data.origin||page.origin.length>400)return send(res,400,{});
        target=page.origin;lastSeen=Date.now();
        replyPoll({});
        const entry={res,timer:setTimeout(()=>replyPoll({}),12000)};poll=entry;
        res.on('close',()=>{if(poll===entry){clearTimeout(entry.timer);poll=null;}});
        dispatch();return;
      }
      if(req.url!=='/result' || !pending || data.id!==pending.id || !pending.sent)return send(res,409,{});
      if(data.error)finish('授权网页未能完成操作。请检查连接后重试。');
      else if(pending.action==='selection' && typeof data.text==='string')finish(null,{text:data.text.slice(0,6000),origin:target});
      else if(pending.action!=='selection' && typeof data.moved==='boolean')finish(null,{moved:data.moved});
      else return send(res,400,{});
      send(res,200,{});
    }catch{if(!res.headersSent&&!res.destroyed)send(res,400,{});}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {
    async command(key,action){
      if(action==='pair'){
        reset();owner=key;code=secret();codeUntil=Date.now()+120000;
        return {code:server.address().port+'-'+code};
      }
      if(key!==owner || (token && Date.now()>expires)){
        if(action==='status')return {connected:false,target:''};
        throw Error('请在本机设置中重新配对浏览器。');
      }
      if(action==='disconnect'){reset();return {};}
      if(action==='status')return {connected:Boolean(token),target:Date.now()-lastSeen<30000?target:''};
      if(!actions.has(action)||!token||!target||Date.now()-lastSeen>30000)throw Error('请在目标网页中授权或重新连接本机。');
      if(pending)throw Error('请等待当前浏览器操作结束。');
      return new Promise((resolve,reject)=>{
        pending={action,id:randomUUID(),resolve,reject,sent:false,timer:setTimeout(()=>finish('浏览器操作未收到回执，请核对目标页面。'),18000)};
        dispatch();
      });
    },
    close(){reset();server.closeAllConnections();server.close();},
  };
}

if(import.meta.main){
  const relay=await startDesktopBrowserRelay();
  const reader=createInterface({input:process.stdin});
  reader.on('line',async line=>{
    let id;
    try{
      const request=JSON.parse(line);id=request.id;
      const result=await relay.command(request.key,request.action);
      process.stdout.write(JSON.stringify({type:'agent-relay',id,ok:true,...result})+'\n');
    }catch(error){process.stdout.write(JSON.stringify({type:'agent-relay',id,ok:false,error:error.message})+'\n');}
  });
  reader.on('close',()=>relay.close());
}
