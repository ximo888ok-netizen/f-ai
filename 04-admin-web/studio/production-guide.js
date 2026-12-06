import { h } from './live-ui.js';

const phrases = {
  image:[['主体保真','保持商品外观比例、标签和标识一致'],['平台留白','给商品主图预留平台文案空间'],
    ['材质细节','用微距侧光展示商品表面纹理'],['数据对比','用已核实的实测数据说明商品卖点']],
  video:[['开场特写','前三秒以商品细节特写开场'],['平稳推镜','镜头缓慢推近，突出商品表面纹理'],
    ['卖点字幕','按镜头节奏编排卖点字幕'],['自然转场','保持转场前后光线与商品朝向一致']],
};
const steps = {
  quick:['描述商品和使用场景，可添加商品原图或风格参考图。','选择目标平台、尺寸与张数，核对模型与积分后生成。'],
  advanced:['填写完整提示词，可从收藏带入，或添加商品参考图。','设置图片尺寸、画质和张数，核对费用后生成。'],
  agent:['描述商品并设置目标平台、尺寸和张数。','先逐张策划，检查画面方案，再确认生成成品。'],
  prompt:['选择文字、首帧图或参考视频作为输入。','填写创作要求，选择直接生成或先编导。','核对模型、画幅、时长、声音与积分，再提交视频。'],
};

export function productionGuide(kind,mode) {
  const guide=steps[mode];
  return '<details class="live-fold" data-production-guide><summary>'+(guide?'分步指引':'创作短语')+'</summary>'+
    (guide?'<ol>'+guide.map(s=>'<li>'+h(s)+'</li>').join('')+'</ol>':'')+
    '<div class="live-row" role="group" aria-label="添加到当前创作要求">'+phrases[kind].map(([label,value])=>
      '<button class="smallbtn" type="button" data-phrase="'+h(value)+'">+ '+h(label)+'</button>').join('')+
    '</div><span class="live-muted" role="status"></span></details>';
}

export function bindProductionGuide(scope) {
  const guide=scope.querySelector('[data-production-guide]');
  if(!guide)return;
  const form=guide.closest('form'),field=form.elements.prompt ?? form.elements.notes;
  guide.addEventListener('click',event=>{
    const button=event.target.closest('[data-phrase]');
    if(!button || field.disabled || field.readOnly || field.closest('[inert]'))return;
    const phrase=button.dataset.phrase;
    const status=guide.querySelector('[role=status]');
    if(field.value.includes(phrase)){status.textContent='当前创作要求已包含该短语。';return;}
    const value=field.value+(field.value.trim()?'；':'')+phrase;
    if(field.maxLength>=0 && value.length>field.maxLength){status.textContent='已达到字数上限，请先缩短创作要求。';return;}
    field.value=value;
    field.dispatchEvent(new Event('input',{bubbles:true}));
    status.textContent='已添加到创作要求。';
    field.focus();
  });
}
