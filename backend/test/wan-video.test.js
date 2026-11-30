import assert from 'node:assert/strict';
import test from 'node:test';
import { dashScopeVideoBase, pollVideo, startVideo, wanVideoError } from '../src/model-video.js';
import { PendingModelJob, requestUpstream } from '../src/model-http.js';

const native='https://dashscope.aliyuncs.com/api/v1/';
const route={id:'synthetic-wan',model:'wan3.0-video-prime',protocol:'wan3-video'};
const synthesis='/api/v1/services/aigc/video-generation/video-synthesis';
const id='fixture-video-01';
const payload={
  parameters:{prompt:'合成陶瓷杯样片',ratio:'16:9',options:{durationSeconds:5,resolution:'480p',generateAudio:false}},
  assets:[],
};

test('Wan requests use the official endpoint, submit text or first frame, and poll an MP4 result',async ()=>{
  const compatible=new URL('compatible-mode/v1/',native.replace('/api/v1/','/'));
  assert.equal(dashScopeVideoBase(compatible,route.protocol).href,native);
  assert.equal(dashScopeVideoBase(new URL('https://gateway.example.test/custom/'),route.protocol),undefined);
  const requests=[];
  const responses=[
    {output:{task_id:id,task_status:'PENDING'}},
    {output:{task_status:'RUNNING'}},
    {output:{task_status:'SUCCEEDED',video_url:'https://videos.example.test/fixture.mp4'}},
    {output:{task_id:id,task_status:'PENDING'}},
  ];
  const call=(path,body,headers)=>requestUpstream(new URL(path,native),{body,headers,
    fetcher:async (url,options)=>{
      requests.push({url,options,body:options.body ? JSON.parse(options.body) : undefined});
      return Response.json(responses.shift());
    },
  });
  const initial=await startVideo(route,payload,call);
  assert.ok(initial instanceof PendingModelJob);
  assert.equal(initial.id,id);
  assert.ok(await pollVideo(route,id,call) instanceof PendingModelJob);
  assert.deepEqual(await pollVideo(route,id,call),{type:'video',url:'https://videos.example.test/fixture.mp4',modelId:route.id});
  await startVideo(route,{...payload,assets:[{mediaType:'image/png',dataBase64:'Zml4dHVyZQ=='}]},call);
  assert.equal(requests[0].url.pathname,synthesis);
  assert.equal(requests[0].options.headers['X-DashScope-Async'],'enable');
  assert.deepEqual(requests[0].body.input,{prompt:payload.parameters.prompt});
  assert.deepEqual(requests[0].body.parameters,{ratio:'16:9',duration:5,resolution:'480P',audio:false});
  assert.equal(requests[1].options.method,'GET');
  assert.equal(requests[1].url.pathname,'/api/v1/tasks/'+id);
  assert.deepEqual(requests[3].body.input.media,[{type:'first_frame',url:'data:image/png;base64,Zml4dHVyZQ=='}]);
  assert.equal(responses.length,0);
});

test('Wan distinguishes unavailable model service from authentication, billing and missing tasks',async ()=>{
  const responses=[
    Response.json({code:'AccessDenied.Unpurchased'},{status:403}),
    Response.json({code:'Model.AccessDenied'},{status:403}),
    Response.json({output:{task_status:'FAILED',code:'Arrearage'}}),
    Response.json({output:{task_status:'UNKNOWN'}}),
  ];
  const call=(path,body,headers)=>requestUpstream(new URL(path,native),{
    body,headers,repeatable:body===undefined,withErrorCode:true,fetcher:async ()=>responses.shift(),
  });
  await assert.rejects(startVideo(route,payload,call),{code:'VIDEO_PROVIDER_NOT_ACTIVATED',status:403,retryable:false});
  await assert.rejects(startVideo(route,payload,call),{code:'VIDEO_PROVIDER_MODEL',status:403,retryable:false});
  await assert.rejects(pollVideo(route,id,call),{code:'VIDEO_PROVIDER_BILLING'});
  await assert.rejects(pollVideo(route,id,call),{code:'VIDEO_PROVIDER_JOB_MISSING'});
  assert.equal(wanVideoError('InvalidApiKey',401),'VIDEO_PROVIDER_AUTH');
  assert.equal(wanVideoError('InvalidParameter',400),'VIDEO_PROVIDER_INPUT_REJECTED');
  assert.equal(wanVideoError(undefined,429),'VIDEO_PROVIDER_THROTTLED');
  assert.equal(responses.length,0);
});
