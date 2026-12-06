import { h } from './live-ui.js';
import { totalSeconds } from './live-product-video-draft.js';
import { shotLabel } from './live-product-video-view.js';

export function frameAt(shots, time) {
  let offset=0;
  for (const [i,shot] of shots.entries()) {
    if(time<offset+shot.dur || i===shots.length-1) return {i,shot,local:Math.max(0,time-offset)};
    offset+=shot.dur;
  }
}

export function previewStep(state) {
  const {board,checks,delivery}=state;
  const total=totalSeconds(board.shots);
  const outputs = delivery?.outputs || [];
  return '<div class="pv-columns"><section><h3>分镜预览 <small>'+h(board.brief.ratio)+' · '+total+' 秒</small></h3>'+
    '<div class="pv-screen" data-pv-screen data-ratio="'+h(board.brief.ratio)+'"><div data-pv-image></div>'+
    '<span class="pv-ai">AI 生成</span><div data-pv-card></div><p data-pv-caption></p></div><audio data-pv-audio hidden></audio>'+
    '<div class="pv-player"><button type="button" class="plain" data-pv-play>播放</button>'+
    '<input type="range" min="0" max="'+total+'" step="0.05" value="0" aria-label="预览进度" data-pv-seek><output data-pv-clock></output></div>'+
    '<div class="pv-timeline" aria-label="镜头时间轴">'+board.shots.map((s,i)=>'<button type="button" class="plain" data-pv-segment="'+i+'" title="'+
      h(shotLabel(s,i))+'">'+(i+1)+' · '+s.dur+'s</button>').join('')+'</div><p data-pv-voice class="live-muted"></p></section>'+
    '<section><h3>成片自检 <small>'+checks.filter(c=>c.passed).length+' / '+checks.length+'</small></h3>'+
    '<ul class="pv-checks">'+checks.map(c=>'<li data-pass="'+Boolean(c.passed)+'"><strong>'+h(c.label)+'</strong><span>'+
      (c.passed?'通过':'待检查')+'</span><small>'+h(c.detail)+'</small></li>').join('')+'</ul>'+
    '<p class="live-muted">导出的 MP4 包含 AI 角标和文件元数据标识。</p></section></div>'+
    '<section class="pv-delivery"><h3>导出与交付</h3><div class="live-row">'+
    [['json','下载 storyboard.json'],['txt','下载 prompts.txt'],['copy','复制 JSON'],['render',outputs.length?'读取已渲染版本':'渲染三种画幅 MP4']].map(([id,label])=>
      '<button type="button" class="'+(id==='render'?'primary':'plain')+'" data-pv-action="'+id+'">'+label+'</button>').join('')+
    '</div><div data-pv-copy-fallback></div>'+
    (outputs.length?'<h4>已交付 · 工作区版本 '+h(delivery.revision)+'</h4><div class="pv-outputs">'+outputs.map((out,i)=>
      '<div><strong>'+h(out.ratio)+'</strong><small>'+h(out.width)+' × '+h(out.height)+'</small><div class="live-row">'+
      '<button class="plain" type="button" data-pv-watch="'+i+'">播放成片</button><button class="plain" type="button" data-pv-download="'+i+'">下载 MP4</button></div></div>').join('')+
      '</div><video data-pv-final-video controls playsinline hidden></video><button type="button" class="plain" data-pv-action="meta">下载 meta.json</button>':'')+
    '</section>';
}

export function scopedMediaUrls(ctx) {
  const cache=new Map(),urls=[];
  ctx.signal.addEventListener('abort',()=>urls.splice(0).forEach(url=>URL.revokeObjectURL(url)),{once:true});
  return function getUrl(id) {
    if (!id) return Promise.resolve('');
    if (!cache.has(id)) cache.set(id,ctx.api('/v1/assets/'+encodeURIComponent(id)+'/content',{raw:true})
      .then(r=>r.blob()).then(blob=>{
        if (!ctx.active()) return '';
        const url=URL.createObjectURL(blob);urls.push(url);return url;
      }).catch(error=>{cache.delete(id);throw error;}));
    return cache.get(id);
  };
}

export function bindPreview(host, board, getUrl) {
  const find=selector=>host.querySelector(selector);
  const seek=find('[data-pv-seek]'), play=find('[data-pv-play]'), caption=find('[data-pv-caption]');
  const picture=find('[data-pv-image]'), clock=find('[data-pv-clock]'), voice=find('[data-pv-voice]'), audio=find('[data-pv-audio]');
  const total=totalSeconds(board.shots), reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const segments=Array.from(host.querySelectorAll('[data-pv-segment]'));
  let time=0,last=-1,raf=0,anchor=0,playing=false,active=true;
  const current=i=>active && last===i && host.isConnected;
  function synchronize(media,local,force=false) {
    if(!media?.getAttribute('src') || media.readyState<1) return;
    const target=Number.isFinite(media.duration)?Math.min(local,media.duration):local;
    if(force || Math.abs(media.currentTime-target)>.35) media.currentTime=target;
    if (playing && media.paused && !media.ended) void media.play().catch(()=>{});
    if (!playing && !media.paused) media.pause();
  }
  function loadMedia(shot,i) {
    picture.replaceChildren();audio.pause();audio.removeAttribute('src');audio.load();
    const media=document.createElement(shot.videoAssetId?'video':'img');
    if(shot.videoAssetId){media.muted=true;media.playsInline=true;}else media.alt=shot.asset;
    picture.append(media);
    const fail=()=>{if(current(i)) picture.textContent='此镜头的素材预览不可用';};
    media.onerror=fail;
    const load=(element,id)=>getUrl(id).then(url=>{if(current(i) && url)element.src=url;});
    void load(media,shot.videoAssetId||shot.assetId).catch(fail);
    if(shot.audioAssetId) void load(audio,shot.audioAssetId).catch(()=>{if(current(i))voice.textContent='此镜头的配音预览不可用';});
    const onload=()=>{if(current(i)) paint(true);};
    if(shot.videoAssetId) media.onloadedmetadata=onload;
    audio.onloadedmetadata=onload;
    voice.textContent=shot.vo?'口播：'+shot.vo:'';
    find('[data-pv-card]').textContent=shot.cardText || '';
    caption.textContent=shot.subtitle;
    segments.forEach((node,index)=>node.setAttribute('aria-pressed',String(index===i)));
  }
  function paint(force=false) {
    const frame=frameAt(board.shots,time);
    if(!frame)return;
    if(last!==frame.i){last=frame.i;loadMedia(frame.shot,frame.i);}
    const child=picture.firstElementChild;
    if(child?.tagName==='IMG'&&!reduced) {
      const portion=Math.min(1,frame.local/frame.shot.dur);
      child.style.transform = /固定|静止/.test(frame.shot.motion)?'none':/拉远/.test(frame.shot.motion)?
        'scale('+(1.12-.12*portion)+')':'scale('+(1+.12*portion)+')';
    } else if(child?.tagName==='VIDEO') synchronize(child,frame.local,force);
    synchronize(audio,frame.local,force);
    seek.value=String(time);clock.textContent=time.toFixed(1)+' / '+total+' 秒';
    play.textContent=playing?'暂停':time>=total?'重播':'播放';
  }
  function tick(now) {
    if(!active || !playing)return;
    time=Math.min(total,(now-anchor)/1000);
    if(time>=total) playing=false;
    paint();
    if(playing)raf=requestAnimationFrame(tick);
  }
  function setTime(value) {time=value;anchor=performance.now()-time*1000;paint(true);}
  play.onclick=()=>{playing=!playing;if(playing && time>=total)time=0;setTime(time);cancelAnimationFrame(raf);if(playing)raf=requestAnimationFrame(tick);};
  seek.oninput=()=>setTime(Number(seek.value));
  segments.forEach((node,i)=>{node.onclick=()=>setTime(totalSeconds(board.shots.slice(0,i)));});
  paint();
  return ()=>{active=false;cancelAnimationFrame(raf);audio.pause();picture.querySelector('video')?.pause();find('[data-pv-final-video]')?.pause();};
}
