import { confirmDialog, path, uid } from './live-ui.js';
import { describeError } from './studio-errors.js';
import { downloadContent } from './live-text-delivery.js';
import { downloadAsset } from './live-files.js';
import { waitForModelTask } from './live-agent-model.js';
import { mountShotModels } from './live-product-shot-models.js';
import { assetStep, bindAssetStep, eligibleImage } from './live-product-video-assets.js';
import { openProductDraft, productBoards, promptText, totalSeconds } from './live-product-video-draft.js';
import { intentStep, promptStep, shotStep, workspaceFrame } from './live-product-video-view.js';
import { bindPreview, previewStep, scopedMediaUrls } from './live-product-video-preview.js';
import { drawExampleCanvas, importBoardDialog, loadExampleBoard } from './live-product-video-exchange.js';

const post = body=>({method:'POST',body});
const exampleTitle='示例 · 桌面收纳盒';

export async function productVideoPage(ctx,id,{navigation='',planner,fresh=false,localOnly=false}={}) {
  if(fresh){
    const initial=openProductDraft(ctx,undefined,null,{fresh:true});
    if(initial.write()){
      history.replaceState(history.state,'','#desk/video');
      return ctx.go('desk/video');
    }
  }
  const [library,remote,directory,catalog]=await Promise.all([ctx.all('/v1/assets'),
    id&&!localOnly?ctx.api(productBoards+'/'+path(id)):null,ctx.api('/v1/models?capabilityId=model.chat'),planner?null:ctx.api('/v1/plugins')]);
  if (!ctx.active())return;
  planner??=catalog.models.capabilities.find(c=>c.id==='model.chat');
  let cache=openProductDraft(ctx,id,remote,{fresh}), state=cache.state;
  if(localOnly&&!cache.restored)throw new Error('本机已找不到这份草稿，请从「我的分镜」重新选择。');
  if(!remote && state.revision) {
    try {
      const latest=await ctx.api(productBoards+'/'+path(state.id));
      if(!ctx.active())return;
      cache=openProductDraft(ctx,state.id,latest);state=cache.state;
    } catch(error) {
      if(![403,404].includes(error.status))throw error;
      state.delivery=null;state.conflict=true;state.dirty=true;
      cache.message='工作区原分镜已不可用。当前显示本机草稿，可以另存为新分镜。';
    }
  }
  const settings=()=>({product:state.board.product,brief:state.board.brief});
  const signature=()=>JSON.stringify(settings());
  if(state.board.shots.length && !state.shotInputs)state.shotInputs=state.promptInputs||signature();
  const staleShots=()=>Boolean(state.board.shots.length && state.shotInputs!==signature());
  let busy=false, disposeStage=()=>{}, cacheError=!cache.write(), assetSelection={files:[]};
  const getUrl=scopedMediaUrls(ctx);
  ctx.html(navigation+workspaceFrame());
  const root=document.querySelector('[data-product-video]'), stage=root.querySelector('[data-pv-stage]');
  const find=selector=>root.querySelector(selector);
  function show(message) {if(ctx.active())find('[data-pv-status]').textContent=message;}
  function summary() {
    find('[data-pv-stale]').hidden=!staleShots();
    find('[data-pv-saved]').textContent=[state.board.product.title||'未命名商品视频',
      state.revision?'工作区版本 '+state.revision:'尚未保存到工作区',
      cacheError?'本机草稿存储不可用':state.dirty?'改动已保存在本机':''].filter(Boolean).join(' · ');
  }
  function persist(){cacheError=!cache.write();summary();}
  function changed() {
    state.board.shots.forEach((shot,i)=>{shot.idx=i+1;});
    state.dirty=true;state.checks=[];state.delivery=null;persist();
  }
  async function run(task) {
    if(busy||!ctx.active())return;
    busy=true;root.inert=true;root.setAttribute('aria-busy','true');
    try {await task();}
    catch(error){if(ctx.active() && error.name!=='AbortError')show(describeError(error));}
    finally{if(ctx.active()){root.inert=false;root.removeAttribute('aria-busy');}busy=false;}
  }
  function draw() {
    if(!ctx.active())return;
    disposeStage();disposeStage=()=>{};
    const {board,step}=state;
    summary();
    root.querySelectorAll('[data-pv-step]').forEach(node=>{
      const n=Number(node.dataset.pvStep);
      if(n===step)node.setAttribute('aria-current','step');else node.removeAttribute('aria-current');
      node.disabled=n>3&&!board.shots.length || n===3&&!board.prompts.system;
    });
    const prev=find('[data-pv-action=prev]'),next=find('[data-pv-action=next]'),save=find('[data-pv-action=save]');
    prev.hidden=step===1;next.hidden=step===5||(step===3&&!board.shots.length);
    next.textContent=step===4?'预览与自检':step===2?'生成拍摄提示词':'下一步';
    save.hidden=!board.shots.length;save.textContent=state.conflict?'另存为新分镜':'保存到工作区';
    if(step===1) {
      stage.innerHTML=assetStep(board.product.assets,library)+'<div class="pv-exchange"><div class="pv-example"><canvas data-pv-example-image role="img" aria-label="灰绿色带盖收纳盒的合成示意图"></canvas><div><strong>'+exampleTitle+'</strong>'+
        '<span>3 张合成商品图 · 20 秒分镜</span></div></div><div class="live-row">'+
        '<button type="button" class="plain" data-pv-action="example">载入示例</button>'+
        '<button type="button" class="plain" data-pv-action="import">导入 storyboard.json</button></div></div>';
      drawExampleCanvas(find('[data-pv-example-image]'));
      disposeStage=bindAssetStep(stage,ctx,state,library,{changed,run,show,refresh:draw,getUrl,pending:assetSelection});
    }
    if(step===2)stage.innerHTML=intentStep(board);
    if(step===3)stage.innerHTML=promptStep(state,directory.items,planner);
    if(step===4){
      stage.innerHTML=shotStep(state);
      const shot=board.shots[state.selectedShot],host=find('[data-pv-shot-models]');
      if(shot&&host)void mountShotModels(host,ctx,board,state.selectedShot,patch=>{
        if(!ctx.active() || !host.isConnected)return;
        Object.assign(shot,patch);changed();draw();show('已将生成素材应用到本镜。');
      },{boardId:state.id,shotKey:shot.id}).catch(error=>{if(host.isConnected)host.textContent=describeError(error);});
    }
    if(step===5){stage.innerHTML=previewStep(state);disposeStage=bindPreview(stage,board,getUrl);}
  }
  function inputsReady() {
    const {product,brief}=state.board;
    if(!product.assets.length)throw new Error('请先在第一步添加商品图。');
    if(product.assets.some(a=>!library.some(file=>file.id===a.id && eligibleImage(file))))throw new Error('有素材已不可用，请在第一步重新选择。');
    if(!product.title.trim()||!brief.text.trim())throw new Error('请在第二步填写商品名称和创作意图。');
    if(product.points.length>12||product.points.some(v=>v.length>120))throw new Error('最多填写 12 条卖点，每条不超过 120 字。');
  }
  async function prepare() {
    inputsReady();
    const signature=JSON.stringify(settings());
    const result=await ctx.api(productBoards+'/generate',post({...settings(),mode:'local',idempotencyKey:uid()}));
    if(!ctx.active())return;
    state.board.prompts=result.storyboard.prompts;
    state.promptInputs=signature;state.attempt=null;changed();
  }
  function checkShots() {
    const {shots}=state.board;
    if(!shots.length||shots.some(s=>!s.visual.trim()||!s.assetId||!Number.isInteger(s.dur)||s.dur<2||s.dur>8))
      throw new Error('请为每个镜头填写画面提示词、选择素材并设置 2–8 秒的整数时长。');
    if(totalSeconds(shots)>60)throw new Error('镜头总时长最多 60 秒，请调短时长或移除镜头。');
  }
  async function go(step) {
    if(step===state.step)return;
    if(step>state.step){
      if(!state.board.product.assets.length)throw new Error('请先添加至少一张商品图。');
      if(step>=3)inputsReady();
      if(step===3 && (JSON.stringify(settings())!==state.promptInputs || !state.board.prompts.system)){
        if(!state.board.prompts.system || await confirmDialog('根据当前资料重写提示词？','重写将替换三段提示词，已编辑的分镜仍可继续使用。','重写','保留当前提示词'))await prepare();
        else state.promptInputs=JSON.stringify(settings());
      }
      if(step>=4)checkShots();
    }
    if(step===5) {
      inputsReady();checkShots();show('正在检查当前分镜…');
      const response=await ctx.api(productBoards+'/check',post({storyboard:state.board}));
      if(!ctx.active())return;
      state.board=response.storyboard;state.checks=response.checks;
    }
    state.step=step;persist();draw();show('');
  }
  async function generate() {
    inputsReady();
    const payload={...settings(),prompts:state.board.prompts,mode:state.mode,...(state.mode==='auto'&&state.modelId?{modelId:state.modelId}:{})};
    const signature=JSON.stringify(payload);
    let attempt=state.attempt;
    if(!attempt || attempt.signature!==signature){
      const cost=state.mode==='auto'&&planner?.available?planner.cost:0;
      if ((state.board.shots.length||cost) && !await confirmDialog('生成分镜脚本',
        (state.board.shots.length?'现有镜头编辑会被替换。':'')+(cost?'本次模型任务将预占 '+cost+' 积分。':''),'确认生成'))return;
      attempt=state.attempt={signature,key:uid()};persist();
    }
    const request=()=>ctx.api(productBoards+'/generate',post({...payload,idempotencyKey:attempt.key,...(attempt.taskId?{taskId:attempt.taskId}:{})}));
    show('正在生成分镜…');
    let result=await request();
    if(!ctx.active())return;
    if(result.taskId) {
      attempt.taskId=result.taskId;persist();draw();show('工作区模型正在生成分镜…');
      const task=await waitForModelTask(ctx,{id:attempt.taskId,state:'queued'},20000);
      if(!ctx.active())return;
      if(['queued','running'].includes(task.state))return show('模型仍在执行，可继续上次生成或打开任务详情。');
      result=await request();
      if(!ctx.active())return;
      if(result.taskId)return show('模型正在处理，可继续上次生成。');
    }
    state.board=result.storyboard;
    state.board.shots.forEach(s=>{s.id=uid();});
    state.shotInputs=JSON.stringify(settings());state.promptInputs=state.shotInputs;
    state.generation=result.generation;state.selectedShot=0;state.attempt=null;state.step=4;
    changed();draw();show(result.generation.reason || (result.generation.source==='model'?'模型分镜已生成。':'本地规则分镜已生成。'));
  }
  async function save() {
    inputsReady();checkShots();
    if(staleShots())throw new Error('请先按当前资料重新规划，或选择「保留现有镜头」。');
    if(!state.dirty && state.revision)return;
    let boardId=state.id,revision=state.revision,submitted=state.board;
    if(state.conflict) {
      if(!state.copyAttempt){
        if(!await confirmDialog('另存为新分镜','将当前本机编辑保存为独立分镜。','另存'))return false;
        state.copyAttempt={id:uid(),board:structuredClone(state.board)};persist();
      }
      boardId=state.copyAttempt.id;revision=0;submitted=state.copyAttempt.board;
    }
    const target=productBoards+'/'+path(boardId);
    let result;
    try{result=await ctx.api(target,{method:'PUT',body:{revision,storyboard:submitted}});}
    catch(error){if(error.code==='STORYBOARD_CHANGED'){state.conflict=true;persist();draw();}throw error;}
    if(!ctx.active())return false;
    const forked=state.conflict;
    const current=state.board,hasLaterEdits=forked && JSON.stringify(current)!==JSON.stringify(submitted);
    if(forked){
      cache.forget();cache=openProductDraft(ctx,result.id,result);
      state=Object.assign(cache.state,{step:state.step,selectedShot:state.selectedShot});
      if(id){id=result.id;history.replaceState(history.state,'','#desk/video/workbench/'+path(id));}
    }
    delete state.copyAttempt;
    state.conflict=false;state.revision=result.revision;state.checks=result.checks;state.board=hasLaterEdits?current:result.storyboard;
    state.shotInputs=signature();
    state.delivery=hasLaterEdits?null:result.delivery;state.dirty=hasLaterEdits;
    persist();draw();show('分镜已保存到工作区，版本 '+state.revision+'。');
    if(hasLaterEdits)return save();
    return true;
  }
  function editShot(action) {
    const shots=state.board.shots,index=state.selectedShot;
    if(action==='add') {
      if(shots.length>=24)return;
      const asset=state.board.product.assets[0];if(!asset)throw new Error('请先添加商品图。');
      shots.splice(index+1,0,{id:uid(),beat:'feature',assetId:asset.id,asset:asset.name,dur:2,motion:'固定',visual:'',negative:state.board.prompts.negative,vo:'',subtitle:''});
      state.selectedShot=index+1;
    } else if(action==='remove') {
      if(shots.length===1)return;
      shots.splice(index,1);state.selectedShot=Math.min(index,shots.length-1);
    } else {
      const next=index+(action==='up'?-1:1);if(!shots[next])return;
      [shots[index],shots[next]]=[shots[next],shots[index]];state.selectedShot=next;
    }
    changed();draw();
  }
  async function replaceDraft(action) {
    if(action==='example' && !await confirmDialog('载入合成示例','将合成演示图片上传至当前工作区，并在独立草稿中载入示例分镜。','上传并载入'))return;
    if(cacheError && state.dirty && !await confirmDialog('替换当前编辑？','本机存储不可用，当前编辑还未保存到工作区。','继续','返回编辑'))return;
    let board;
    if(action==='example'){
      show('正在准备示例图片与分镜…');
      const example=await loadExampleBoard(ctx);
      if(!ctx.active())return;
      library.unshift(...example.assets.filter(a=>!library.some(x=>x.id===a.id)));board=example.board;
    }
    if(action==='import'){board=await importBoardDialog(ctx,library);if(!board||!ctx.active())return;}
    // A separate draft never writes back to the opened workspace revision.
    cache=openProductDraft(ctx,undefined,null,{fresh:true});state=cache.state;assetSelection={files:[]};
    if(board){
      state.board=board;board.shots.forEach(s=>{s.id||=uid();});
      state.shotInputs=signature();state.promptInputs=state.shotInputs;state.dirty=true;state.step=4;
    }
    persist();
    if(id && !cacheError){ctx.go('desk/video');return;}
    draw();show(board?'已载入分镜，可继续编辑。':'已开始新稿。');
  }
  async function command(action) {
    if(action==='keep-shots'){state.shotInputs=signature();persist();show('已确认按当前资料沿用现有镜头。');return;}
    if(action==='replan'){
      await prepare();if(!ctx.active())return;
      state.step=3;persist();draw();show('已根据新资料更新拍摄提示词，请确认后生成分镜。');return;
    }
    if(action==='prev'||action==='next')return go(state.step+(action==='next'?1:-1));
    if(['add','remove','up','down'].includes(action))return editShot(action);
    if(['import','example','fresh'].includes(action))return replaceDraft(action);
    if(action==='save')return save();
    if(action==='generate')return generate();
    if(action==='clear-video'||action==='clear-audio'){
      delete state.board.shots[state.selectedShot][action==='clear-video'?'videoAssetId':'audioAssetId'];changed();draw();return;
    }
    if(action==='prepare'){if(!await confirmDialog('重写拍摄提示词？','将使用当前商品与意图替换原有三段提示词。','重写'))return;await prepare();draw();show('提示词已更新。');return;}
    const board=state.board,json=()=>JSON.stringify(board,null,2);
    if(['json','copy','txt'].includes(action)&&staleShots())throw new Error('导出前请先重新规划，或选择「保留现有镜头」。');
    if(action==='json')return downloadContent('storyboard.json',json(),'application/json;charset=utf-8');
    if(action==='txt')return downloadContent('prompts.txt',promptText(board));
    if(action==='meta')return downloadContent('meta.json',JSON.stringify(state.delivery.meta,null,2),'application/json;charset=utf-8');
    if(action==='copy'){
      try{await navigator.clipboard.writeText(json());show('已复制分镜 JSON。');}
      catch{const box=find('[data-pv-copy-fallback]');box.innerHTML='<label>手动复制 JSON<textarea readonly></textarea></label>';const control=box.querySelector('textarea');control.value=json();control.focus();control.select();}
    }
    if(action==='render'){
      if(await save()===false || !ctx.active())return;
      show('正在合成竖屏、方形与横屏视频…');
      state.delivery=await ctx.api(productBoards+'/'+path(state.id)+'/export',post({revision:state.revision}));
      if(!ctx.active())return;
      persist();draw();show('三种画幅已渲染，可以播放或下载。');
    }
  }
  root.addEventListener('input',event=>{
    const target=event.target,group=target.dataset.pvGroup;
    if(!group||busy)return;
    const board=state.board,record=group==='shot'?board.shots[state.selectedShot]:board[group],key=target.name;
    let value=target.value;
    if(key==='points')value=value.split('\n').map(v=>v.trim()).filter(Boolean);
    if(key==='dur')value=Number(value);
    const previous=record[key];
    record[key]=value;
    if(group==='shot' && previous!==value){
      if(['visual','motion','negative','assetId'].includes(key) && record.videoAssetId){
        delete record.videoAssetId;find('[data-pv-applied-video]')?.remove();show('画面设置已改变，已切回商品图预览。');
      }
      if(key==='vo' && record.audioAssetId){
        delete record.audioAssetId;find('[data-pv-applied-audio]')?.remove();show('口播已修改，重新生成配音后可应用到本镜。');
      }
    }
    if(group==='prompts' && key==='negative' && previous!==value){
      for(const shot of board.shots.filter(s=>s.negative===previous)){
        shot.negative=value;delete shot.videoAssetId;
      }
    }
    if(group==='shot'&&key==='assetId')record.asset=board.product.assets.find(a=>a.id===value)?.name||'';
    if(group==='shot'&&key==='dur'){
      find('[data-pv-total]').textContent=totalSeconds(board.shots);
      find('[data-pv-shot="'+state.selectedShot+'"] small').textContent=value+' 秒';
    }
    changed();
  });
  root.addEventListener('change',event=>{
    if(event.target.matches('[data-pv-mode]')){state.mode=event.target.value;persist();draw();}
    if(event.target.matches('[data-pv-model]')){state.modelId=event.target.value;persist();}
  });
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button||busy)return;
    if(button.hasAttribute('data-pv-step'))void run(()=>go(Number(button.dataset.pvStep)));
    if(button.hasAttribute('data-pv-action'))void run(()=>command(button.dataset.pvAction));
    if(button.hasAttribute('data-pv-shot')){state.selectedShot=Number(button.dataset.pvShot);persist();draw();}
    if(button.hasAttribute('data-pv-download'))void run(async()=>{
      const out=state.delivery.outputs[Number(button.dataset.pvDownload)];
      await downloadAsset(ctx,out.assetId,'商品视频-'+out.ratio.replace(':','x')+'.mp4');
    });
    if(button.hasAttribute('data-pv-watch'))void run(async()=>{
      const out=state.delivery.outputs[Number(button.dataset.pvWatch)],video=find('[data-pv-final-video]');
      video.src=await getUrl(out.assetId);if(ctx.active()){video.hidden=false;await video.play();}
    });
  });
  ctx.signal.addEventListener('abort',()=>disposeStage(),{once:true});
  draw();show(cache.message);
}
