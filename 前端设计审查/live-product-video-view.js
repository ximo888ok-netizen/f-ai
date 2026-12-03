import { field, h, input, link, modelLabel, select, textarea } from './live-ui.js';
import { steps, totalSeconds } from './live-product-video-draft.js';

function textField(label, group, key, value, limit, rows) {
  const attrs = 'data-pv-group="'+group+'" maxlength="'+limit+'"';
  return field(label,rows?textarea(key,attrs+' rows="'+rows+'"',value):input(key,attrs+' value="'+h(value)+'"'));
}
function choice(label,key,values,value) {
  const options=values.map(item=>Array.isArray(item)?item:[item,item]);
  if (!options.some(([id])=>String(id)===String(value))) options.push([value,value]);
  return field(label,select(key,options.map(([id,name])=>[String(id),name]),String(value),'data-pv-group="brief"'));
}
export function intentStep({product:p,brief:b}) {
  return '<div class="pv-columns"><section><h3>商品资料</h3><div class="pv-fields">'+
    textField('商品名称','product','title',p.title,120)+
    '<div class="pv-pair">'+textField('品类','product','category',p.category,120)+textField('价格','product','price',p.price,80)+'</div>'+
    textField('已确认的卖点（每行一条）','product','points',p.points.join('\n'),1452,4)+
    textField('规格参数','product','specs',p.specs,700,2)+textField('结尾行动指引','product','cta',p.cta,120)+'</div></section>'+
    '<section><h3>创作意图</h3><div class="pv-fields">'+textField('描述希望看到的成片','brief','text',b.text,2000,4)+
    '<div class="pv-pair">'+choice('目标时长','dur',[10,15,30,45,60].map(n=>[n,n+' 秒']),b.dur)+
    choice('主画幅','ratio',[['9:16','9:16 竖屏'],['1:1','1:1 方形'],['16:9','16:9 横屏']],b.ratio)+'</div>'+
    textField('目标受众','brief','audience',b.audience,300)+textField('必须强调','brief','emphasis',b.emphasis,300)+
    choice('画面风格','style',['清爽科技感','生活温暖感','高级黑金','日系极简','硬核参数风'],b.style)+
    '<div class="pv-pair">'+choice('口播语气','tone',['朋友推荐式','专业测评式','促销叫卖式','安静高级感'],b.tone)+
    choice('镜头偏好','shotPref',['特写为主','场景为主','参数浮层','对比演示'],b.shotPref)+'</div></div></section></div>';
}

export function promptStep(state,models,planner) {
  const p=state.board.prompts;
  return '<div class="pv-columns"><section><h3>拍摄指令</h3><div class="pv-fields">'+
    textField('系统提示词','prompts','system',p.system,2000,6)+textField('用户提示词','prompts','user',p.user,6000,7)+
    textField('负向提示词','prompts','negative',p.negative,800,3)+'</div></section>'+
    '<section><h3>分镜生成方式</h3><div class="pv-fields">'+field('使用方式',select('mode',[
      ['local','本地规则 · 免积分'],['auto',planner?.available?'工作区文本模型 · '+planner.cost+' 积分':'工作区文本模型 · 未配置时使用本地规则'],
    ],state.mode,'data-pv-mode'))+
    (state.mode==='auto'?field('文本模型',select('modelId',[['','工作区默认模型'],...models.map(m=>[m.id,modelLabel(m)])],state.modelId,'data-pv-model')):'')+
    '<button type="button" class="plain" data-pv-action="prepare">根据当前资料重写提示词</button>'+
    '<button type="button" class="primary" data-pv-action="generate">'+
    (state.attempt?'继续上次生成':state.board.shots.length?'重新生成分镜':'生成分镜脚本')+'</button>'+
    (state.attempt?.taskId?link('查看模型任务','tasks/'+state.attempt.taskId):'')+
    (state.generation?'<p class="live-muted">'+h(state.generation.reason|| (state.generation.source==='model'?'已使用工作区模型生成。':'已使用本地规则生成。'))+'</p>':'')+
    '</div></section></div>';
}

const beatLabels = {hook:'开场钩子',feature:'卖点展示',spec:'参数说明',scene:'使用场景',packaging:'包装展示',cta:'行动指引'};
export const shotLabel = (shot,i)=>'镜头 '+(i+1)+' · '+(beatLabels[shot.beat]||shot.beat||'商品展示');
export function shotStep(state) {
  const {shots,product}=state.board;
  const index=state.selectedShot,s=shots[index];
  if(!s)return '<p>请先生成分镜脚本。</p>';
  return '<div class="pv-shot-layout"><section><h3>镜头顺序 <small>'+shots.length+' 镜 · <span data-pv-total>'+totalSeconds(shots)+'</span> 秒</small></h3>'+
    '<ol class="pv-shot-list">'+shots.map((shot,i)=>'<li><button type="button" class="plain" data-pv-shot="'+i+'"'+
      (i===index?' aria-current="true"':'')+'><span>'+h(shotLabel(shot,i))+'</span><small>'+h(shot.dur)+' 秒</small></button></li>').join('')+'</ol>'+
    '<button type="button" class="plain" data-pv-action="add"'+(shots.length>=24?' disabled':'')+'>添加镜头</button></section>'+
    '<section><div class="pv-toolbar"><h3>'+h(shotLabel(s,index))+'</h3><div class="live-row">'+
    [['up','上移',!index],['down','下移',index===shots.length-1],['remove','移除',shots.length===1]].map(([id,title,disabled])=>
      '<button type="button" class="plain" data-pv-action="'+id+'"'+(disabled?' disabled':'')+'>'+title+'</button>').join('')+'</div></div>'+
    '<div class="pv-fields"><div class="pv-pair">'+field('镜头素材',select('assetId',product.assets.map(a=>[a.id,a.role+' · '+a.name]),s.assetId,'data-pv-group="shot"'))+
    field('时长（秒）',input('dur','data-pv-group="shot" type="number" min="2" max="8" step="1" value="'+h(s.dur)+'"'))+'</div>'+
    '<div class="pv-pair">'+field('叙事作用',select('beat',Object.entries({...beatLabels,...(beatLabels[s.beat]?{}:{[s.beat]:s.beat})}),s.beat,'data-pv-group="shot"'))+
    textField('运镜方式','shot','motion',s.motion,80)+'</div>'+textField('逐镜头画面提示词','shot','visual',s.visual,600,3)+
    textField('逐镜头负向提示词','shot','negative',s.negative,800,2)+
    textField('口播（建议 26 字内）','shot','vo',s.vo,120,2)+textField('字幕（建议 16 字内）','shot','subtitle',s.subtitle,120)+
    '</div><div class="pv-applied">'+
    (s.videoAssetId?'<p data-pv-applied-video>本镜已应用视频素材 <button type="button" class="plain" data-pv-action="clear-video">改用商品图</button></p>':'')+
    (s.audioAssetId?'<p data-pv-applied-audio>本镜已应用配音素材 <button type="button" class="plain" data-pv-action="clear-audio">移除配音</button></p>':'')+
    '</div><div data-pv-shot-models></div></section></div>';
}

export function workspaceFrame() {
  return '<article class="pv-workbench" data-product-video><header class="pv-heading"><div><h2>商品视频工作台</h2>'+
    '<p class="live-muted" data-pv-saved></p></div><div class="live-row">'+link('我的分镜','media/storyboards')+
    '<button type="button" class="plain" data-pv-action="fresh">开始新稿</button></div></header>'+
    '<nav class="pv-steps" aria-label="商品视频制作步骤">'+steps.map((name,i)=>
      '<button type="button" data-pv-step="'+(i+1)+'"><small>0'+(i+1)+'</small><span>'+name+'</span></button>').join('')+'</nav>'+
    '<div role="note" class="pv-stale" data-pv-stale hidden><strong>镜头仍基于旧资料</strong>'+
    '<span>商品资料或创作意图已更改。请按当前资料重新规划，或确认沿用手编镜头。</span><div class="live-row">'+
    '<button type="button" class="plain" data-pv-action="replan">按新资料重新规划</button>'+
    '<button type="button" class="plain" data-pv-action="keep-shots">保留现有镜头</button></div></div>'+
    '<div class="pv-card"><div data-pv-stage></div><footer class="pv-footer"><div class="live-row">'+
    '<button type="button" class="plain" data-pv-action="prev">上一步</button><button type="button" class="primary" data-pv-action="next">下一步</button>'+
    '</div><button type="button" class="plain" data-pv-action="save">保存到工作区</button></footer></div>'+
    '<p data-pv-status role="status" aria-live="polite"></p></article>';
}
