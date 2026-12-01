import assert from 'node:assert/strict';
import test from 'node:test';
import { mediaChoiceTool, mediaRequestKind, parseMediaPlan, mediaImageArgs } from '../../前端设计审查/live-agent-media.js';
import { runTurn } from '../../前端设计审查/live-agent-loop.js';
import { createAgentTools } from '../../前端设计审查/live-agent-actions.js';

const plan={kind:'video',labels:['晨光剪影','冲泡细节','茶园纪实'],directions:['用晨光勾勒茶壶轮廓。','特写茶叶舒展和水纹。','从茶园远景切到杯口。']};
const prompt='用茶壶做一个短视频';
const user={sequence:1,role:'user',content:{text:prompt}};

test('creation intent distinguishes requests to make media from analysis, copy and cancelled work',()=>{
  for(const text of ['我想生成图片','给第一款做两张白底主图','帮我画一只猫','生成一张猫咪插画','文生图']) assert.equal(mediaRequestKind(text),'image',text);
  for(const text of ['想用这张图做成视频','帮我拍一条商品宣传片','generate a video',prompt]) assert.equal(mediaRequestKind(text),'video',text);
  for(const text of ['检查这个图片','请下载刚才生成的视频','生成短视频脚本','如何生成图片','不用生成视频','做方形主图','查商品']) assert.equal(mediaRequestKind(text),null,text);
  const args=mediaImageArgs('拼多多，做两张 3:4 白底图','按要求制作',[{ref:'图1'}]);
  assert.deepEqual(args,{prompt:'按要求制作',count:2,platform:'拼多多',imageType:'白底图',size:'900x1200',referenceImages:['图1']});
});

test('text-only models propose three validated directions and malformed or missing models leave a usable chooser',async()=>{
  const thread={messages:[user],pictures:[],products:[],references:[],summary:'',summaryThrough:0};
  const calls=[], events=[];
  let output='\x60\x60\x60json\n'+JSON.stringify(plan)+'\n\x60\x60\x60';
  const ctx={signal:new AbortController().signal,active:()=>true,workspace:{name:'茶具'},api:async(url,options)=>{
    if(url==='/v1/plugins')return {items:[{id:'video',enabled:true,capabilities:[{id:'video.compose',available:true}]}]};
    assert.equal(url,'/v1/tasks');calls.push(options.body);
    return {id:'planning',state:'succeeded',cost:2,result:{text:output}};
  }};
  const tools=createAgentTools(ctx,thread);
  const params={turnId:'tea',mediaKind:'video',user,model:{id:'plain',toolCalls:false},tools,onEvent:event=>events.push(event)};
  let answer=await runTurn(ctx,thread,params);
  assert.equal(answer.credits,2);
  assert.equal(answer.mediaGuide.source,'model');
  assert.deepEqual(answer.mediaGuide.options.map(c=>c.label),plan.labels);
  assert.equal(calls[0].parameters.tools,undefined);
  assert.match(calls[0].parameters.messages[0].content,/文字生成视频/);
  assert.ok(!events.some(e=>e.type==='delta'));
  const malformed={...plan,labels:['重复','重复','第三项']};
  output=JSON.stringify(malformed);
  assert.equal(parseMediaPlan({text:output},'video'),null);
  answer=await runTurn(ctx,thread,params);
  assert.equal(answer.mediaGuide.source,'preset');assert.equal(answer.mediaGuide.options.length,3);
  const noModel=await runTurn(ctx,thread,{...params,model:null});
  assert.equal(noModel.mediaGuide.source,'preset');assert.equal(noModel.credits,0);assert.equal(calls.length,2);
  assert.deepEqual(parseMediaPlan({toolCalls:[{name:mediaChoiceTool.name,arguments:JSON.stringify(plan)}]},'video'),plan.labels.map((label,i)=>({label,direction:plan.directions[i]})));
});
