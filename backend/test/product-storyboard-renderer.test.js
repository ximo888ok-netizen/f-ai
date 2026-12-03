import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createCanvas } from '@napi-rs/canvas';
import { localStoryboard,normalizeInput } from '../src/product-storyboard-contract.js';
import { createVideoDelivery } from '../src/video-renderer.js';

const ffmpeg=process.env.FAI_TEST_FFMPEG_PATH,ffprobe=process.env.FAI_TEST_FFPROBE_PATH;
const encoder=process.env.FAI_TEST_VIDEO_ENCODER ?? 'libx264';
const exec=promisify(execFile);
const run=async (tool,args)=>(await exec(tool,args,{encoding:'buffer',windowsHide:true,timeout:30000,maxBuffer:8*1024*1024})).stdout;

function fixtureImage() {
  const canvas=createCanvas(240,320);
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#e7e9e5';
  ctx.fillRect(0,0,240,320);
  ctx.fillStyle='#235849';
  ctx.fillRect(70,90,100,175);
  ctx.fillStyle='#b9c9b4';
  ctx.fillRect(75,70,90,26);
  ctx.fillStyle='#c9deac';
  ctx.fillRect(91,140,58,34);
  return canvas.toBuffer('image/png');
}

const sampleRate=48000;
function tone(seconds) {
  const samples=Math.round(seconds*sampleRate);
  const wav=Buffer.alloc(44+samples*2);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(sampleRate,24);wav.writeUInt32LE(sampleRate*2,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write('data',36);wav.writeUInt32LE(samples*2,40);
  for (let i=0;i<samples;i++) wav.writeInt16LE(Math.round(10000*Math.sin(i*2*Math.PI*400/sampleRate)),44+i*2);
  return wav;
}

const defaultShot={durationMs:2000,bytes:Buffer.from('placeholder')};
test('parameter shots include only the supplied product fields, including when specifications are empty',()=>{
  for (const [fields,expected] of [
    [{price:'HK$79'},'随行杯\n售价 HK$79'],
    [{category:'水具'},'随行杯\n品类 水具'],
    [{price:'79',category:'水具',specs:'容量 500 mL'},'随行杯\n售价 79 · 品类 水具\n容量 500 mL'],
  ]) {
    const input=normalizeInput({title:'随行杯',assets:[{name:'杯',role:'主图'}],...fields},{dur:10,ratio:'9:16',text:'展示商品'});
    const {shots}=localStoryboard(input.product,input.brief);
    assert.equal(shots.find(s=>s.beat==='spec').cardText,expected);
    assert.equal(shots[0].cardText,'');
  }
});

test('rejects invalid product timelines and media sizes before starting native encoders',async ()=>{
  const render=createVideoDelivery({ffmpeg:process.execPath,ffprobe:process.execPath}).productStoryboard;
  for (const shots of [[],[{...defaultShot,durationMs:1001}],[{...defaultShot,clip:Buffer.alloc(11*1024*1024)}],
    [{...defaultShot,voice:{bytes:Buffer.from('x'),mediaType:'text/html'}}]]) {
    await assert.rejects(render({shots}),error=>error.code==='PRODUCT_STORYBOARD_MEDIA_INVALID');
  }
});

test('renders approved product shots, Chinese cards, aligned speech, silence and three marked MP4 deliveries',
  {skip:!(ffmpeg && ffprobe),timeout:240000},async t=>{
    const directory=await mkdtemp(join(tmpdir(),'product-storyboard-test-'));
    t.after(()=>rm(directory,{recursive:true,force:true}));
    const clip=join(directory,'short.mp4');
    await run(ffmpeg,['-v','error','-f','lavfi','-i','color=c=0x2f6992:s=160x160:r=25','-t','0.52','-c:v',encoder,clip]);
    const source=fixtureImage();
    const product={title:'随行杯',price:'79 元',category:'水具',specs:'容量 500 毫升',cta:'查看商品详情',points:['轻巧便携']};
    const shots=[{...defaultShot,bytes:source,kind:'spec',caption:'随行保温杯',motion:'缓慢推近'},
      {...defaultShot,bytes:source,kind:'cta',clip:await readFile(clip),caption:'查看商品详情',
        voice:{bytes:tone(.55),mediaType:'audio/wav'}}];
    const render=createVideoDelivery({ffmpeg,ffprobe,encoder}).productStoryboard;
    const {outputs,meta}=await render({shots,product});
    assert.deepEqual(meta.shots.map(s=>[s.video,s.audio]),[['animated_image','silence'],['archived_clip','voice']]);
    assert.deepEqual(meta.ai_disclosure,{visible:'AI GENERATED',explicit:true,implicit_metadata:true});
    assert.equal(meta.shots[0].cardText,'随行杯\n售价 79 元 · 品类 水具\n容量 500 毫升');
    assert.equal(meta.durationMs,4000);
    assert.equal(meta.checks.length,6);
    assert.deepEqual(meta.checks.map(c=>c.status),['passed','no_match',...Array(4).fill('pending_review')]);
    assert.deepEqual(outputs.map(s=>[s.ratio,s.width,s.height]),[['9:16',1080,1920],['1:1',1080,1080],['16:9',1920,1080]]);
    const evidence=process.env.FAI_PRODUCT_VIDEO_EVIDENCE_DIR;
    if (evidence) await mkdir(evidence,{recursive:true});
    const copy=async (name,bytes)=>{
      const path=join(directory,name);
      await writeFile(path,bytes);
      if (evidence) await writeFile(join(evidence,name),bytes);
      return path;
    };
    const files=[];
    for (const {ratio,width,height,bytes} of outputs) {
      const path=await copy('product-'+ratio.replace(':','x')+'.mp4',bytes);
      const info=JSON.parse(await run(ffprobe,['-v','error','-show_streams','-show_format','-of','json',path]));
      const [video,audio]=info.streams;
      assert.equal(video.width,width);assert.equal(video.height,height);
      assert.equal(video.codec_name,'h264');assert.equal(video.pix_fmt,'yuv420p');
      assert.equal(video.r_frame_rate,'25/1');assert.equal(Number(video.nb_frames),100);
      assert.equal(audio.codec_name,'aac');assert.ok(Math.abs(Number(audio.duration)-4)<0.03);
      assert.equal(info.format.tags.fai_ai_generated,'true');
      files.push(path);
    }
    // Sample actual decoded audio after the silent photo, during the clip's short utterance and during its padded tail.
    const pcm=await run(ffmpeg,['-v','error','-i',files[0],'-map','0:a:0','-ac','1','-ar','8000','-f','s16le','-']);
    const energy=offset=>{
      let total=0;
      for (let i=0;i<800;i++) total+=Math.abs(pcm.readInt16LE(2*(offset+i)));
      return total/800;
    };
    assert.ok(energy(4000)<25 && energy(17000)>500 && energy(27000)<25,'per-shot speech starts on its own cue and pads to the cut');

    // Compare the decoded product edges to prove the photo moves while the overlaid subtitle remains fixed.
    const frame=(at,filter)=>run(ffmpeg,['-v','error','-ss',String(at),'-i',files[0],'-frames:v','1','-vf',filter,
      '-pix_fmt','rgb24','-threads','1','-f','rawvideo','-']);
    const spec=await frame(.1,'crop=860:220:92:188');
    for(let row=0;row<3;row++) {
      let ink=0;
      for(let y=row*73;y<(row+1)*73;y++) for(let x=0;x<860;x++) if(spec[(y*860+x)*3]>190) ink++;
      assert.ok(ink>100,'the rendered product title, price/category and specifications occupy three readable rows');
    }
    const first=await frame(.1,'crop=1080:600:0:650,scale=270:150');
    const next=await frame(1.8,'crop=1080:600:0:650,scale=270:150');
    let changed=0;
    for (let i=0;i<first.length;i+=3) if (Math.abs(first[i]-next[i])>30) changed++;
    assert.ok(changed>180,'product edges visibly shift during Ken Burns zoom');
    const finalColor=await frame(3.9,'crop=10:10:535:955,scale=1:1');
    assert.ok(finalColor[2]>finalColor[0]+40,'short model clip holds its blue final frame to the scheduled cut');
    const badge=await frame(3.8,'crop=350:85:730:1835,scale=175:42');
    let white=0;
    for (let i=0;i<badge.length;i+=3) if (badge[i]>200 && badge[i+1]>200 && badge[i+2]>200) white++;
    assert.ok(white>55,'visible AI badge survives composition');
    // Compare the six ideographs separately: repeated missing-glyph boxes would have the same stroke pattern.
    const card=await frame(3.9,'crop=312:90:92:182');
    const stroke=(x,y)=>card[(y*312+x)*3]>170;
    for(let glyph=0;glyph<6;glyph++) {
      let ink=0,different=0;
      for(let y=0;y<90;y++) for(let x=0;x<52;x++) {
        const on=stroke(52*glyph+x,y);
        if (on) ink++;
        if (glyph && on!==stroke(52*(glyph-1)+x,y)) different++;
      }
      assert.ok(ink>75 && (!glyph || different>100),'legible distinct CTA glyph '+(glyph+1));
    }
    await copy('meta.json',JSON.stringify(meta,null,2)+'\n');
  });
