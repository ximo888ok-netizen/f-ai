import { stat, writeFile } from 'node:fs/promises';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { drawAiBadge } from './ai-export-mark.js';
import { ApiError } from './http.js';
import { advertisingTerms, matrix, shotCardText } from './product-storyboard-contract.js';
import { decodeImage, drawFitted } from './raster.js';

const {w:width,h:height}=matrix.find(profile=>profile.ratio==='9:16');
const fps=25;
const inputLimit=10*1024*1024;
const outputLimit=64*1024*1024;
const invalid=message=>new ApiError(422,'PRODUCT_STORYBOARD_MEDIA_INVALID',message);
const audioFormats={'audio/mpeg':['-f','mp3'],'audio/wav':['-f','wav'],'audio/mp4':['-f','mov','-enable_drefs','0'],
  'audio/webm':['-f','matroska']};
const fontChoices=['Microsoft YaHei','Noto Sans CJK SC','Noto Sans SC','PingFang SC','SimHei','WenQuanYi Zen Hei'];

function captionFont() {
  const name=fontChoices.find(family=>GlobalFonts.has(family));
  if (name) return '"'+name+'", sans-serif';
  // Some Linux font managers expose only the first regional face in the Noto collection.
  const cjk='/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc';
  if (process.platform==='linux' && (GlobalFonts.has('Product CJK') || GlobalFonts.registerFromPath(cjk,'Product CJK'))) {
    return '"Product CJK", sans-serif';
  }
  throw new ApiError(503,'VIDEO_CJK_FONT_UNAVAILABLE','视频字幕需要中文字体。Linux 渲染机请安装 fonts-noto-cjk。');
}

function linesOf(ctx,text,limit) {
  const lines=[];
  for (const paragraph of String(text).trim().split(/\r?\n/)) {
    let line='';
    for (const glyph of paragraph) {
      if (line && ctx.measureText(line+glyph).width>limit) {lines.push(line);line='';}
      line+=glyph;
    }
    if (line) lines.push(line);
  }
  return lines;
}

function drawPanel(ctx,text,{font,size,x,y,w,maxHeight,bottom=false}) {
  const padding=28;
  let lines,lineHeight;
  for (;;) {
    ctx.font='bold '+size+'px '+font;
    lines=linesOf(ctx,text,w-2*padding);
    lineHeight=Math.ceil(size*1.4);
    if (lines.length*lineHeight+2*padding<=maxHeight) break;
    if (size<=24) throw invalid('文字超过参数卡或字幕的可读范围，请缩短文字或拆分镜头。');
    size-=4;
  }
  const h=2*padding+lines.length*lineHeight;
  const top=bottom?y-h:y;
  ctx.fillStyle='rgba(16,24,40,0.86)';
  ctx.fillRect(x,top,w,h);
  ctx.fillStyle='white';
  ctx.textBaseline='middle';
  lines.forEach((line,i)=>ctx.fillText(line,x+padding,top+padding+(i+0.5)*lineHeight));
}

async function overlay(shot,product,font) {
  const canvas=createCanvas(width,height);
  const ctx=canvas.getContext('2d');
  const box={x:64,w:width-128,font};
  const card=shotCardText(product,shot.kind);
  if (card) drawPanel(ctx,card,{...box,y:160,size:52,maxHeight:1160});
  if (shot.caption) drawPanel(ctx,shot.caption,{...box,y:height-170,size:56,maxHeight:320,bottom:true});
  drawAiBadge(ctx,width,height);
  return canvas.encode('png');
}

function photoFilter(shot,frames) {
  const motion=shot.motion || '';
  if (/固定|静止|static|locked/i.test(motion)) return 'fps=25,tpad=stop_mode=clone:stop_duration='+frames/fps;
  const pan=/平移|横移|环绕|pan|orbit/i.test(motion);
  const zoomOut=/拉远|拉出|zoom.out/i.test(motion);
  const delta='0.10*on/'+Math.max(1,frames-1);
  const zoom=pan?'1.1':zoomOut?'1.10-'+delta:'1+'+delta;
  const x=pan?'(iw-iw/zoom)*on/'+(frames-1):'iw/2-iw/zoom/2';
  return "zoompan=z='"+zoom+"':x='"+x+"':y='ih/2-ih/zoom/2':d="+frames+':s='+width+'x'+height+':fps='+fps;
}

function requireInputs(shots,audio) {
  if (!Array.isArray(shots) || shots.length<1 || shots.length>24) throw invalid('分镜数必须在 1 到 24 之间。');
  const unique=new Set();
  function add(bytes) {
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength>inputLimit) throw invalid('单份输入素材必须有效，且不超过 10 MiB。');
    unique.add(bytes);
  }
  function addAudio(voice) {
    if (!Object.hasOwn(audioFormats,voice.mediaType)) throw invalid('需要 MP3、WAV、M4A 或 WebM 音频。');
    add(voice.bytes);
  }
  let durationMs=0;
  for (const shot of shots) {
    if (!Number.isInteger(shot.durationMs) || shot.durationMs<2000 || shot.durationMs>8000 || shot.durationMs%1000) {
      throw invalid('单镜时长须为 2 至 8 整秒。');
    }
    durationMs+=shot.durationMs;
    add(shot.bytes);
    if (shot.clip) add(shot.clip);
    if (shot.voice) addAudio(shot.voice);
  }
  if (audio && shots.some(shot=>shot.voice)) throw invalid('请选择整条配音或分镜配音。');
  if (audio) addAudio(audio);
  if (durationMs>60000 || [...unique].reduce((size,bytes)=>size+bytes.byteLength,0)>64*1024*1024) {
    throw invalid('分镜总时长上限 60 秒，素材合计上限 64 MiB。');
  }
  return durationMs;
}

function compliance(product,shots) {
  const matches=advertisingTerms(product,shots.map(shot=>({...shot,subtitle:[shot.caption,shot.cardText].filter(Boolean).join('\n')})));
  return [
    {id:'ai_disclosure',label:'AI 生成标识',status:'passed',visible:true,metadata:true},
    {id:'advertising_words',label:'广告用词筛查',status:matches.length?'review_required':'no_match',matches},
    ...[['portrait','肖像授权'],['music','配乐授权'],['category','类目要求'],['authenticity','商品真实性']]
      .map(([id,label])=>({id,label,status:'pending_review'})),
  ];
}

export async function renderProductStoryboard({shots,product={},audio,signal},tools) {
  const {file,ffmpeg,ffprobe,run,inspectClip,verify,base,protocols,mp4Input,videoEncoding,audioEncoding,mux}=tools;
  const durationMs=requireInputs(shots,audio);
  const duration=durationMs/1000;
  const font=captionFont();
  const startedAt=Date.now();
  const deadline=startedAt+4*60*1000;
  async function encode(args) {
    signal?.throwIfAborted();
    const remaining=deadline-Date.now();
    if (remaining<=0) throw new ApiError(503,'VIDEO_EXPORT_TIMEOUT','分镜渲染超时。');
    await run(ffmpeg,[...base,'-filter_threads','1',...args],Math.min(90000,remaining),signal);
  }
  // Use lossless mono PCM while joining short utterances, so encoder priming cannot shift later cues.
  async function writeTrack(track,seconds,index) {
    const out=file('voice-'+index+'.wav');
    const samples=Math.round(seconds*48000);
    if (!track) {
      // The silence source is bounded by its output duration, including when all shots are silent.
      await encode(['-f','lavfi','-i','anullsrc=r=48000:cl=mono','-t',String(seconds),'-c:a','pcm_s16le',out]);
      return;
    }
    const input=file('input-voice-'+index);
    await writeFile(input,track.bytes);
    const args=[...protocols,...audioFormats[track.mediaType],'-i',input];
    const info=JSON.parse(await run(ffprobe,['-v','error',...args,'-show_entries','stream=codec_type:format=duration','-of','json'],10000));
    const length=Number(info.format?.duration);
    // Streamed WebM files can lack a duration header. Decode to a bounded PCM file before measuring.
    if (!info.streams?.some(stream=>stream.codec_type==='audio')) throw invalid('配音素材不含音轨。');
    const raw=file('voice-'+index+'.pcm');
    await encode([...args,'-map','0:a:0','-vn','-ac','1','-ar','48000','-t','61','-f','s16le',raw]);
    const {size}=await stat(raw);
    const factor=(size/2)/samples;
    if (!size || factor>2.01 || size>60.1*48000*2 || length>60.1) throw invalid('配音超出镜头可读时长，请缩短口播或延长镜头。');
    const filter=[...(factor>1?['atempo='+factor.toFixed(6)]:[]),'apad','atrim=end_sample='+samples].join(',');
    await encode([...protocols,'-f','s16le','-ac','1','-ar','48000','-i',raw,'-af',filter,'-c:a','pcm_s16le',out]);
  }

  const manifest=[],voices=[];
  const shotVoices=shots.some(shot=>shot.voice);
  for (const [index,shot] of shots.entries()) {
    signal?.throwIfAborted();
    const seconds=shot.durationMs/1000;
    const frames=shot.durationMs*fps/1000;
    let input,filter;
    if (shot.clip) {
      const video=file('source-'+index+'.mp4');
      await writeFile(video,shot.clip);
      await inspectClip(video);
      input=[...mp4Input,'-threads','2','-max_pixels','2073600','-i',video];
      filter='scale='+width+':'+height+':force_original_aspect_ratio=decrease:force_divisible_by=2,pad='+width+':'+height+
        ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=25,tpad=stop_mode=clone:stop_duration='+seconds;
    } else {
      let image;
      try {image=await decodeImage(shot.bytes);} catch {throw invalid('分镜参考图无法解码。');}
      const canvas=createCanvas(width,height);
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#151a22';
      ctx.fillRect(0,0,width,height);
      drawFitted(ctx,image,0,0,width,height);
      const imageFile=file('source-'+index+'.png');
      await writeFile(imageFile,await canvas.encode('png'));
      input=[...protocols,'-threads','1','-i',imageFile];
      filter=photoFilter(shot,frames);
    }
    const layer=file('overlay-'+index+'.png');
    await writeFile(layer,await overlay(shot,product,font));
    const name='shot-'+index+'.mp4';
    await encode([...input,...protocols,'-threads','1','-i',layer,'-filter_complex_threads','1','-filter_complex',
      '[0:V:0]'+filter+'[base];[base][1:v]overlay=eof_action=repeat,setsar=1[v]','-map','[v]','-an',
      '-frames:v',String(frames),...videoEncoding,'-fs',String(outputLimit),file(name)]);
    manifest.push('file '+name,'duration '+seconds);
    if (shotVoices) {
      await writeTrack(shot.voice,seconds,index);
      voices.push('file voice-'+index+'.wav');
    }
  }
  const list=file('shots.txt');
  await writeFile(list,manifest.join('\n')+'\n');
  const concat=['-f','concat','-safe','1'];
  let trackArgs;
  if (voices.length) {
    const tracks=file('voices.txt');
    await writeFile(tracks,voices.join('\n')+'\n');
    trackArgs=[...protocols,...concat,'-i',tracks];
  } else if (audio) {
    await writeTrack(audio,duration,'full');
    trackArgs=[...protocols,'-i',file('voice-full.wav')];
  } else {
    trackArgs=['-f','lavfi','-i','anullsrc=r=48000:cl=mono'];
  }
  const master=file('portrait.mp4');
  await encode([...protocols,...concat,'-i',list,...trackArgs,'-map','0:v:0','-map','1:a:0',
    '-c:v','copy',...audioEncoding,'-t',String(duration),...mux(true),master]);
  const outputs=[];
  for (const {ratio,w,h} of matrix) {
    signal?.throwIfAborted();
    const path=ratio==='9:16'?master:file('version-'+w+'x'+h+'.mp4');
    if (path!==master) {
      await encode([...mp4Input,'-threads','2','-i',master,'-map','0:v:0','-map','0:a:0','-vf',
        'scale='+w+':'+h+':force_original_aspect_ratio=decrease:force_divisible_by=2,pad='+w+':'+h+':(ow-iw)/2:(oh-ih)/2,setsar=1',
        ...videoEncoding,'-c:a','copy',...mux(true),path]);
    }
    const bytes=await verify(path,{width:w,height:h,duration,videoDuration:duration,audioDuration:duration,
      hasAudio:true,mark:true,tolerance:0.06,productFps:fps});
    outputs.push({ratio,width:w,height:h,bytes});
  }
  return {outputs,meta:{durationMs,fps,renderMs:Date.now()-startedAt,formats:outputs.map(({ratio,width,height})=>({ratio,width,height})),
    shots:shots.map((shot,index)=>({position:index+1,id:shot.id,durationMs:shot.durationMs,cardText:shotCardText(product,shot.kind),imageAssetId:shot.assetId,
      videoAssetId:shot.videoAssetId,audioAssetId:shot.audioAssetId,
      video:shot.clip?'archived_clip':'animated_image',audio:audio?'full_track':shot.voice?'voice':'silence'})),
    ai_disclosure:{visible:'AI GENERATED',explicit:true,implicit_metadata:true},checks:compliance(product,shots)}};
}
