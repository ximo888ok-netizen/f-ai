import { array, choice, integer, invalid, object, text, uuid } from './http.js';

export const matrix = [
  {ratio:'9:16',w:1080,h:1920,use:'竖屏短视频'},
  {ratio:'1:1',w:1080,h:1080,use:'方形商品展示'},
  {ratio:'16:9',w:1920,h:1080,use:'横屏商品展示'},
];
export const ratios = choice(...matrix.map(item=>item.ratio));
const disclosure = {visible:'AI 生成',explicit:true,implicit_metadata:true};
const role = choice('主图','场景','细节','包装','模特');
const assetSpec = object({id:uuid,name:text(200),role},['name','role']);
export const productSpec = object({
  title:text(120),price:text(80,0),category:text(120,0),points:array(text(120),12),
  specs:text(700,0),cta:text(120,0),assets:array(assetSpec,20,1),
},['title','assets']);
export const briefSpec = object({
  text:text(2000),dur:integer(10,60),ratio:ratios,style:text(80,0),audience:text(300,0),
  emphasis:text(300,0),tone:text(80,0),shotPref:text(80,0),
},['text','dur','ratio']);
export const promptsSpec = object({system:text(2000,0),user:text(6000,0),negative:text(800,0)});
const shotSpec = object({
  id:text(100),idx:integer(1,24),beat:text(60),dur:integer(2,8),visual:text(600),negative:text(800,0),cardText:text(1100,0),
  vo:text(120,0),subtitle:text(120,0),motion:text(80),asset:text(200),assetId:uuid,videoAssetId:uuid,audioAssetId:uuid,
},['dur','visual','vo','subtitle','motion','asset']);
export const storyboardSpec = object({
  schema:{const:'storyboard/v1'},created:{type:'string',format:'date-time'},product:productSpec,brief:briefSpec,
  prompts:promptsSpec,shots:array(shotSpec,24,1),
  export_matrix:array(object({ratio:ratios,w:integer(1,1920),h:integer(1,1920),use:text(160,0)}),3,3),
  ai_disclosure:object({visible:text(120),explicit:{const:true},implicit_metadata:{const:true}}),
});
const compact = (value,max) => [...value].slice(0,max).join('');
const nonblank = (value,field) => {
  const result = value.trim();
  if (!result) throw invalid('请填写'+field+'。');
  return result;
};

export function normalizeInput(product,brief) {
  return {
    product:{
      title:nonblank(product.title,'商品名称'),price:product.price?.trim() ?? '',category:product.category?.trim() ?? '',
      points:(product.points ?? []).map(point=>nonblank(point,'卖点')),specs:product.specs?.trim() ?? '',cta:product.cta?.trim() ?? '',
      assets:product.assets.map(({id,name,role})=>({id:id?.toLowerCase(),name:nonblank(name,'素材名称'),role})),
    },
    brief:{
      text:nonblank(brief.text,'制作意图'),dur:brief.dur,ratio:brief.ratio,style:brief.style?.trim() ?? '',
      audience:brief.audience?.trim() ?? '',emphasis:brief.emphasis?.trim() ?? '',tone:brief.tone?.trim() ?? '',shotPref:brief.shotPref?.trim() ?? '',
    },
  };
}

export function shotCardText(product,beat) {
  if (beat==='cta') return product.cta?.trim() || '';
  if (beat!=='spec') return '';
  const clean=value=>value?.trim().replace(/\s+/gu,' ') || '';
  const price=clean(product.price),category=clean(product.category);
  return [clean(product.title),[price && '售价 '+price,category && '品类 '+category].filter(Boolean).join(' · '),
    clean(product.specs)].filter(Boolean).join('\n');
}

function importedBeat(shot,index,last,product,asset) {
  if (index===0) return 'hook';
  const content=[shot.motion,shot.vo,shot.subtitle].join(' ');
  if (last && ((product.cta && content.includes(product.cta)) || /行动指令|点击|看详情|立即选购|去购买/.test(content))) return 'cta';
  if (/参数|规格|尺寸卡/.test(content) || (product.specs && shot.subtitle && product.specs.includes(shot.subtitle))) return 'spec';
  if (asset.role==='场景' || asset.role==='模特') return 'scene';
  if (asset.role==='包装') return 'packaging';
  return 'feature';
}

export function normalizeStoryboard(input,product,brief) {
  const {prompts,export_matrix}=input;
  if (!matrix.every(({ratio,w,h})=>export_matrix.some(entry=>entry.ratio===ratio && entry.w===w && entry.h===h))) {
    throw invalid('导出矩阵须包含三个规定比例及其交付分辨率。');
  }
  const shots=input.shots.map((shot,index)=>{
    const asset=shot.assetId ? product.assets.find(a=>a.id===shot.assetId.toLowerCase())
      : product.assets.filter(a=>a.name===shot.asset).length===1 && product.assets.find(a=>a.name===shot.asset);
    if (!asset || asset.name!==shot.asset) throw invalid('镜头所选素材与商品素材清单不一致。');
    const beat=shot.beat ?? importedBeat(shot,index,index===input.shots.length-1,product,asset);
    return {...shot,id:shot.id ?? 'shot-'+(index+1),idx:index+1,beat,cardText:shotCardText(product,beat),visual:nonblank(shot.visual,'镜头提示词'),
      motion:nonblank(shot.motion,'运镜'),negative:shot.negative ?? prompts.negative,assetId:asset.id,asset:asset.name,
      ...(shot.videoAssetId ? {videoAssetId:shot.videoAssetId.toLowerCase()} : {}),
      ...(shot.audioAssetId ? {audioAssetId:shot.audioAssetId.toLowerCase()} : {})};
  });
  if (new Set(shots.map(shot=>shot.id)).size!==shots.length) throw invalid('镜头标识不能重复。');
  if (shots.reduce((sum,shot)=>sum+shot.dur,0)>60) throw invalid('分镜总时长上限为 60 秒。');
  return {...input,product,brief,shots};
}

export function advertisingTerms(product,shots) {
  // Instructions can quote prohibited words deliberately. Check the product claims and publication text.
  const claims=[product.title,product.price,product.specs,product.cta,...(product.points ?? []),
    ...shots.flatMap(s=>[s.visual,s.vo,s.subtitle])].join('\n');
  return [...new Set(claims.match(/最|第\s*一|永久|根治|100\s*[%％]|国家级|顶级/gu) ?? [])];
}

export function checkStoryboard({product,brief,prompts,shots}) {
  const duration = shots.reduce((sum,shot)=>sum+shot.dur,0);
  const tests=[
    ['asset-coverage','素材覆盖',product.assets.length>=3,`已有 ${product.assets.length} 张商品素材，建议至少 3 张。`],
    ['shot-count','镜头数量',shots.length>=4,`共 ${shots.length} 个镜头，建议至少 4 个。`],
    ['opening-hook','首镜钩子',shots[0].dur<=3.5,`第一镜 ${shots[0].dur} 秒，建议在 3.5 秒内。`],
    ['duration','总时长',Math.abs(duration-brief.dur)<=2,`实际 ${duration} 秒，目标 ${brief.dur} 秒，容差 2 秒。`],
    ['voice-length','口播长度',shots.every(s=>[...s.vo].length<=26),'每镜口播上限为 26 字。'],
    ['subtitle-length','字幕长度',shots.every(s=>[...s.subtitle].length<=16),'每镜字幕上限为 16 字。'],
    ['ad-terms','宣传用语',advertisingTerms(product,shots).length===0,'检查商品资料、镜头、口播和字幕中的绝对化宣传用语。'],
    ['negative-prompts','负向提示词',Boolean(prompts.negative.trim()) && shots.every(s=>Boolean(s.negative.trim())),'整片和每个镜头均需填写负向提示词。'],
  ];
  return tests.map(([id,label,passed,detail])=>({id,label,passed,detail}));
}

const styleSettings = {
  '清爽科技感':'冷白影棚光，干净背景和轮廓边光','生活温暖感':'暖色窗边侧光，木质桌面和浅景深',
  '高级黑金':'黑色背景，金色边光和低照度硬光','日系极简':'大面积留白，柔和漫射光和低饱和色',
  '硬核参数风':'高对比冷光，工业背景和参数浮层留白',
};
const lighting = style => Object.hasOwn(styleSettings,style) ? styleSettings[style] : '柔和影棚侧光，背景简洁';
const systemPrompt = '你是电商短视频编导。保持商品形状、色彩、商标和包装文字一致，只用输入中已确认的事实。前 3 秒用钩子。每镜用 120 字以内描述主体、动作、运镜、光线、风格、画质。口播最多 26 字，字幕最多 16 字。避免绝对化宣传和未经证实的功效。';
const negativePrompt = '商品变形，比例错误，文字乱码，标志模糊，手指畸形，多余物体，低分辨率，闪烁，过度锐化';

function planPrompts(p,b) {
  const user=[
    '商品：'+p.title+'；类目：'+p.category+'；售价：'+p.price,'卖点：'+p.points.join('；'),'参数：'+p.specs,'收尾行动：'+p.cta,
    '用户原话：'+b.text,'受众：'+b.audience+'；必须强调：'+b.emphasis,'风格：'+b.style+'。'+lighting(b.style),
    '语气：'+b.tone+'；运镜偏好：'+b.shotPref,`目标：${b.dur} 秒，${b.ratio}。以钩子开场，逐项展示卖点，用参数或场景佐证，以行动指令收尾。`,
  ].join('\n');
  return {system:systemPrompt,user,negative:negativePrompt};
}

function allocate(beats,target) {
  const durations=beats.map(()=>2);
  for(let left=target-beats.length*2;left>0;left--) {
    let selected=-1;
    for(const [index,beat] of beats.entries()) {
      if (durations[index]>=(index===0 ? 3 : 8)) continue;
      if (selected===-1 || beat.weight/durations[index]>beats[selected].weight/durations[selected]) selected=index;
    }
    if (selected<0) throw invalid('目标时长超出了当前镜头数量的可分配范围。');
    durations[selected]++;
  }
  return durations;
}

function localShots(p,b,negative) {
  const points=[...p.points].sort((a,c)=>Number(b.emphasis.includes(c))-Number(b.emphasis.includes(a)));
  const feature=points[0] || p.title;
  const beats=[];
  const add=(beat,role,line,action,motion,weight)=>beats.push({beat,role,line,action,motion,weight});
  add('hook','主图',feature,'由商品轮廓快速推至主体，开场突出'+feature,'快速推近',3);
  for(const point of points.slice(0,3).length ? points.slice(0,3) : [p.title]) {
    add('feature','细节',point,'对准参考图可见细节，展示'+point,'微距平移',3.2);
  }
  add('spec','细节',p.specs || (p.price && '售价 '+p.price) || p.category || p.title,'商品靠右摆放，左侧留出已确认参数的展示区','固定',3);
  add('scene','场景',b.audience ? '走进'+compact(b.audience,16)+'的日常' : '看看日常使用场景','从场景全景转到商品，面向'+(b.audience || '使用者'),'缓慢推近',3);
  if (b.dur>=20 || p.assets.some(a=>a.role==='包装')) add('packaging','包装','再看一眼商品外观','沿参考图中可见的包装或商品外沿移动','横向平移',2.6);
  add('cta','主图',p.cta || '查看商品详情','商品居中定格，底部为行动指令留白','固定',2.4);
  while (beats.length*2>b.dur) {
    const extra=beats.findLastIndex(item=>item.beat==='feature');
    beats.splice(beats.filter(item=>item.beat==='feature').length>1 ? extra : beats.findIndex(item=>item.beat==='packaging'),1);
  }
  while (3+8*(beats.length-1)<b.dur) {
    const index=beats.length-1;
    beats.splice(index,0,{beat:'feature',role:'细节',line:feature,action:'切换参考图构图，呈现'+feature,motion:'平移',weight:3});
  }
  const durations=allocate(beats,b.dur);
  return beats.map(({beat,role,line,action,motion},i)=>{
    const asset=p.assets.find(a=>a.role===role) ?? (role==='场景' ? p.assets.find(a=>a.role==='模特') : undefined)
      ?? p.assets.find(a=>a.role==='主图') ?? p.assets[0];
    const camera=b.shotPref && beat==='feature' ? b.shotPref : motion;
    const visual=[compact(p.title,18),compact(action,28),'运镜'+compact(camera,10),lighting(b.style),compact(b.style,8),'高清，保留商品原貌',
      b.tone && compact(b.tone,8),b.emphasis && '强调'+compact(b.emphasis,10),b.text && compact(b.text,16)].filter(Boolean).join('；');
    return {id:'shot-'+(i+1),idx:i+1,beat,cardText:shotCardText(p,beat),dur:durations[i],visual:compact(visual,120),negative,vo:compact(line,26),
      subtitle:compact(line,16),motion:camera,asset:asset.name,assetId:asset.id};
  });
}

export function localStoryboard(product,brief,edited) {
  const prompts=edited ?? planPrompts(product,brief);
  const shots=localShots(product,brief,prompts.negative);
  return {schema:'storyboard/v1',created:new Date().toISOString(),product,brief,prompts,shots,export_matrix:matrix,ai_disclosure:disclosure};
}

export function modelMessages({product,brief,prompts,shots}) {
  const structure='依据给定镜头顺序、时长、商品素材编写每镜细节。只返回 JSON {"user":"扩写后的拍摄简报","shots":[{"visual":"逐镜头视频提示词","vo":"口播","subtitle":"字幕","motion":"运镜"}]}，镜头数量与骨架完全一致。保留原始意图、必强调点和行动指令。';
  const context=JSON.stringify({product,brief,negative:prompts.negative,sequence:shots.map(({beat,dur,asset})=>({beat,dur,asset}))});
  const messages=[{role:'system',content:[systemPrompt,prompts.system,structure].filter(Boolean).join('\n')},
    {role:'user',content:prompts.user || brief.text}];
  for(let i=0;i<context.length;i+=7000) messages.push({role:'user',content:context.slice(i,i+7000)});
  return messages;
}

export function modelStoryboard(base,result) {
  if (typeof result?.text!=='string') return null;
  let data;
  try { data=JSON.parse(result.text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'')); } catch { return null; }
  const valid=(s,max)=>typeof s==='string' && s.trim() && !s.includes('\0') && [...s].length<=max;
  if (!Array.isArray(data?.shots) || data.shots.length!==base.shots.length
    || !data.shots.every(s=>s && valid(s.visual,600) && valid(s.vo,120) && valid(s.subtitle ?? s.sub,120) && valid(s.motion,80))) return null;
  const shots=data.shots.map((s,i)=>({...base.shots[i],visual:compact(s.visual.trim(),120),vo:compact(s.vo.trim(),26),
    subtitle:compact((s.subtitle ?? s.sub).trim(),16),motion:s.motion.trim()}));
  const user=valid(data.user,6000) ? data.user.trim() : base.prompts.user;
  return {...base,prompts:{...base.prompts,user},shots};
}
