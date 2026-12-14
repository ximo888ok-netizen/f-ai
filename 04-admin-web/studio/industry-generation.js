import { uploadMedia } from './live-files.js';
import { field, form, h, heading, input, item, link, list, notice, panel, path, retryKey, select, textarea, date } from './live-ui.js';
import { controls, directory, generationTabs, packOptions, profilesUrl, statusError, traceView, valuesFor } from './industry-forms.js';

const endpoint='/v1/media/images/product-plans';
const thumb=a=>a.mediaType==='image/png'||a.mediaType==='image/jpeg';
export function industryInputs(pack,profiles,assets,state={},storyboard=false) {
  const d=pack.definition;
  return field('企业资料卡',select('profileId',[['','仅使用本次填写的内容'],...profiles.filter(p=>p.packId===pack.id).map(p=>[p.id,p.title])],state.profileId))+
    (storyboard?'':'<div data-profile-actions></div>')+
    controls(d.slots.texts,state.slots,assets)+
    (d.slots.assets??[]).map(s=>{
      const label=s.label+(s.required||s.min?' *':'');
      const picker=field(label,select('asset.'+s.key,assets.map(a=>[a.id,a.name]),state.assetSlots?.[s.key]??[],
        'multiple'+(!storyboard&&(s.required||s.min)?' required':'')+' size="3"'));
      if(storyboard)return picker;
      return '<div class="slot-source" data-source-group="'+h(s.key)+'">'+picker+
        '<div class="slot-action"><p>从素材库选择，或添加自己拍摄、制作的图片。</p>'+
        '<div><label class="smallbtn">上传并选用图片<input class="slot-file" type="file" accept="image/png,image/jpeg" aria-label="上传自有图片到'+h(s.label)+'"></label>'+
        link('管理授权素材','assets')+'</div><span data-source-message role="status">PNG / JPEG，单张 10 MiB 以内</span></div></div>';
    }).join('')+
    (d.compliance?.requireConsent?field('我已取得所用人物肖像的使用授权',input('consent','type="checkbox"'+(state.consent?' checked':''))):'');
}
export function industryValues(pack,data,shotIds=[],draft=false) {
  const result={packId:pack.id,slots:valuesFor(pack.definition.slots.texts,data),assetSlots:{}};
  for(const [index,s] of (pack.definition.slots.assets??[]).entries()){
    let values=data.getAll('asset.'+s.key);
    if(!index&&!values.length&&(s.min||s.required)&&shotIds.length)values=[...new Set(shotIds)].slice(0,s.max??6);
    if(!draft&&values.length>Number(s.max??6))throw Error(s.label+'最多选择 '+s.max+' 张。');
    const min=Math.max(s.required?1:0,s.min??0);
    if(!draft&&values.length<min)throw Error(s.label+'至少选择 '+min+' 张。');
    if(values.length)result.assetSlots[s.key]=values;
  }
  if(data.get('profileId'))result.profileId=data.get('profileId');
  if(pack.definition.compliance?.requireConsent)result.consent=data.has('consent');
  return result;
}
export async function industryImages(ctx) {
  const savedKey='fai.industry.image:'+ctx.account.id+':'+ctx.workspace.id;
  let saved={};try{saved=JSON.parse(sessionStorage.getItem(savedKey))??{};}catch{}
  const [dir,assets,plans,projects]=await Promise.all([directory(ctx),ctx.all('/v1/assets'),ctx.all(endpoint),ctx.all('/v1/projects')]);
  const {packs,effective,offline}=dir;
  if(!ctx.active())return;
  if(offline)throw Object.assign(Error(dir.warnings.join(' ') || '行业服务当前不可用。'),{status:501, fallback:{assets,plans}});
  const [profiles,bases]=await Promise.all([ctx.all(profilesUrl),ctx.all('/v1/knowledge/bases?usage=creation')]);
  if(!ctx.active())return;
  const profileKey='fai.industry.profile:'+ctx.account.id+':'+ctx.workspace.id;
  if(sessionStorage.getItem(profileKey)){saved.profileId=sessionStorage.getItem(profileKey);sessionStorage.removeItem(profileKey);}
  const project=projects.find(item=>item.id===saved.projectId);
  const projectMissing=Boolean(saved.projectId&&!project);
  if(projectMissing)delete saved.projectId;
  let pack=packs.find(p=>p.id===(saved.packId??project?.effectiveIndustryPackId??effective))??packs[0];
  if(!pack)throw Error('当前工作区没有可用行业。');
  const shelf=assets.filter(thumb);
  const key=retryKey();
  function render(){
    const extras=field('项目',select('projectId',[['','当前工作区'],...projects.map(p=>[p.id,p.name])],saved.projectId??''))+
      field('行业包',select('packId',packOptions(packs),pack.id));
    ctx.html(heading('行业图片方案','先预览提示词和使用的资料，保存方案后可逐张修改，再确认生成。')+generationTabs()+
      (projectMissing?notice('原项目已经归档或当前账号无法访问。请核对项目和资料后再保存。'):'')+
      panel('新建方案',form('industry-image',extras+industryInputs(pack,profiles,shelf,saved)+
        field('关联主题 ID（自动匹配资料卡）',input('subjectId','value="'+h(saved.subjectId??'')+'"'))+
        field('补充文档范围',select('baseId',[['','所有已授权创作资料'],...bases.map(b=>[b.id,b.name])],saved.baseId??''))+
        field('画幅',select('ratio',[['','模型默认'],['9:16','9:16 竖版海报'],['3:4','3:4 竖版'],['1:1','1:1 方形'],['4:3','4:3 横版'],['16:9','16:9 宽屏']],saved.ratio??''))+
        field('画面要求',textarea('requirements','maxlength="1000"',saved.requirements??''))+
        field('附加图片数量',input('detailCount','type="number" min="0" max="7" value="'+h(saved.detailCount??0)+'"'))+
        '<button type="button" class="plain" data-preview>预览提示词和来源</button><div data-prompt aria-live="polite"></div><output role="alert"></output>','保存图片方案'))+
      link('上传素材','assets')+panel('已有方案',list(plans,p=>item(p.productName??p.source?.productName,date(p.updatedAt),link('打开方案','image-plans/'+path(p.id))))));
  }
  function bind(){
    const node=document.querySelector('[data-form=industry-image]'),output=node.querySelector('output');
    const profileTools=()=>{
      const id=node.elements.profileId.value,p=profiles.find(x=>x.id===id);
      const required=pack.definition.knowledge.fields.filter(s=>s.required);
      const partial=p&&required.length&&required.filter(s=>String(p.fields?.[s.key]??'').trim()).length/required.length<.6;
      node.querySelector('[data-profile-actions]').innerHTML=link(p?'编辑所选资料卡':'填写企业资料卡',p?'industry/profiles/'+path(p.id)+'/edit/image':'industry/profiles/new/'+path(pack.id)+'/image')+
        (partial?notice('资料不全，效果可能不稳定。'):'');
    };profileTools();
    const read=(draft=false)=>({...industryValues(pack,new FormData(node),[],draft),requirements:node.elements.requirements.value.trim(),detailCount:Number(node.elements.detailCount.value),
      ...(node.elements.ratio.value?{ratio:node.elements.ratio.value}:{}),...(node.elements.subjectId.value.trim()?{subjectId:node.elements.subjectId.value.trim()}:{}),
      ...(node.elements.baseId.value?{baseId:node.elements.baseId.value}:{}),...(node.elements.projectId.value?{projectId:node.elements.projectId.value}:{})});
    const stash=()=>{try{saved=read(true);sessionStorage.setItem(savedKey,JSON.stringify(saved));}catch{}};
    const preview = node.querySelector('[data-preview]');
    const promptPanel = node.querySelector('[data-prompt]');
    let revision = 0;
    const submit=node.querySelector('button.primary');
    const refreshPickers=()=>{
      for(const slot of node.querySelectorAll('[data-source-group] select')){
        if(slot.options.length===0) {
          const empty=new Option('素材库中暂无商品图');
          empty.disabled=true;empty.value='';slot.add(empty);
        }
      }
    };
    refreshPickers();
    for (const section of node.querySelectorAll('[data-source-group]')) {
      const file=section.querySelector('.slot-file'), status=section.querySelector('[data-source-message]'), picker=section.querySelector('select');
      const spec=pack.definition.slots.assets.find(s=>s.key===section.dataset.sourceGroup);
      file.onchange=async()=>{
        const item=file.files?.[0];
        file.value='';
        if(!item || node.hasAttribute('aria-busy') || node.hasAttribute('data-pending'))return;
        if(!['image/png','image/jpeg'].includes(item.type) || !/\.(?:png|jpe?g)$/i.test(item.name) || !item.size || item.size>10*1024*1024){
          status.textContent='请选择 10 MiB 以内的 PNG 或 JPEG 图片。';return;
        }
        if(spec?.max && picker.selectedOptions.length>=spec.max && spec.max>1) {
          status.textContent='当前最多选用 '+spec.max+' 张，请先取消一张。';return;
        }
        const info=new FormData();
        info.set('file',item);info.set('source','自行拍摄或制作');info.set('purpose','行业图片方案');
        const locked=[node.elements.projectId,node.elements.packId,submit,preview,...node.querySelectorAll('.slot-file')].filter(e=>!e.disabled);
        ++revision;promptPanel.replaceChildren();preview.removeAttribute('aria-busy');
        node.setAttribute('aria-busy','true');locked.forEach(e=>e.disabled=true);
        status.textContent='正在上传…';
        try{
          const asset=await uploadMedia(ctx,info);
          if(!ctx.active()||!node.isConnected)return;
          if(!asset?.id)throw Error('上传未完成，请重试。');
          if(!shelf.some(a=>a.id===asset.id))shelf.push(asset);
          for(const slot of node.querySelectorAll('[data-source-group] select')){
            slot.querySelector('option[disabled][value=""]')?.remove();
            if(![...slot.options].some(o=>o.value===asset.id))slot.add(new Option(asset.name||item.name,asset.id));
          }
          const picked=[...picker.selectedOptions].map(o=>o.value).filter(v=>v!==asset.id);
          for(const opt of picker.options)opt.selected=opt.value===asset.id || (spec?.max!==1 && picked.includes(opt.value));
          status.textContent='已选用 '+(asset.name||item.name);
        } catch(err) {
          if(ctx.active()&&node.isConnected)statusError(status,err);
        } finally {
          if(node.isConnected) {
            node.removeAttribute('aria-busy');locked.forEach(e=>e.disabled=false);
            preview.disabled=false;
            picker.dispatchEvent(new Event('input',{bubbles:true}));
          }
        }
      };
    }
    node.oninput=()=>{
      revision++;
      stash();
      output.textContent='';
      promptPanel.replaceChildren();
      preview.disabled = node.elements.packId.disabled;
      preview.removeAttribute('aria-busy');
    };
    node.elements.profileId.onchange=profileTools;
    node.elements.packId.onchange=()=>{
      const next=node.elements.packId.value;saved={...saved,packId:next,projectId:node.elements.projectId.value};
      delete saved.profileId;delete saved.slots;delete saved.assetSlots;delete saved.consent;pack=packs.find(p=>p.id===next);
      sessionStorage.setItem(savedKey,JSON.stringify(saved));render();bind();
    };
    let currentProject = node.elements.projectId.value;
    let projectVersion = 0;
    node.elements.projectId.onchange=async()=>{
      const version = ++projectVersion;
      const projectId=node.elements.projectId.value;
      const submit=node.querySelector('button.primary');
      node.setAttribute('aria-busy','true');
      node.elements.packId.disabled=submit.disabled=preview.disabled=true;
      try {
        const setting=await ctx.api(projectId?'/v1/projects/'+path(projectId)+'/industry':'/v1/workspace/industry');
        if(!ctx.active() || !node.isConnected || version !== projectVersion)return;
        if(!packs.some(item => item.id===setting.effectivePackId))throw Error('项目的行业包已更新，请刷新行业列表。');
        currentProject=projectId;
        if (pack.id!==setting.effectivePackId) {
          node.elements.packId.value=setting.effectivePackId;
          node.elements.packId.onchange();
        } else stash();
      } catch(error) {
        if (!ctx.active() || !node.isConnected || version !== projectVersion) return;
        node.elements.projectId.value=currentProject;
        stash();
        statusError(output,error);
      } finally {
        if (node.isConnected && version === projectVersion) {
          node.removeAttribute('aria-busy');
          node.elements.packId.disabled=submit.disabled=preview.disabled=false;
        }
      }
    };
    preview.onclick=async()=>{
      if(!node.reportValidity() || node.hasAttribute('aria-busy'))return;
      const version=++revision;
      preview.disabled=true;
      preview.setAttribute('aria-busy','true');
      output.textContent='';
      promptPanel.textContent='正在读取资料并生成预览…';
      try {
        const {detailCount,ratio,...data}=read();
        const prompt=await ctx.api('/v1/generation/preview',{method:'POST',body:{surface:'product-image',...data}});
        if(ctx.active() && node.isConnected && revision===version)promptPanel.innerHTML=traceView(prompt);
      } catch(error) {
        if(ctx.active() && node.isConnected && revision===version){promptPanel.replaceChildren();statusError(output,error);}
      } finally {
        if(revision===version){preview.disabled=false;preview.removeAttribute('aria-busy');}
      }
    };
    ctx.submit('industry-image',async()=>{
      if (node.elements.packId.disabled) return;
      try{const data=read();const plan=await ctx.api(endpoint,{method:'POST',body:{id:key(data),...data}});
        sessionStorage.removeItem(savedKey);ctx.go('image-plans/'+path(plan.id));
      }catch(e){statusError(output,e);}
    });
  }
  render();bind();
}

export async function setupBoardIndustry(ctx,entry,assets) {
  const {packs,effective,offline}=await directory(ctx);
  if(offline)throw Object.assign(Error('行业服务当前不可用。'),{status:501});
  const profiles=await ctx.all(profilesUrl);
  const old=Boolean(entry.revision&&!entry.packId);
  const initialId=entry.packId??(old?packs.find(p=>p.packKey==='builtin-ecommerce')?.id:effective);
  let pack=packs.find(p=>p.id===initialId);
  const pinned=old?1:entry.packRevision;
  if(initialId&&(!pack||pinned&&pack.revision!==pinned)){
    pack=await ctx.api('/v1/industry-packs/'+path(initialId)+(pinned?'?revision='+pinned:''));
  }
  if(!pack)throw Error('原行业包不可用，请重新选择。');
  const picks=[pack,...packs.filter(p=>p.id!==pack.id)];
  const current=packs.find(p=>p.id===pack.id);
  const archived=entry.revision && (!current||!current.definition.video?.templates?.some(t=>t.id===entry.configuration.template));
  const prefix=field('行业包',select('boardPack',packOptions(picks),pack.id));
  function body(state){const templates=pack.definition.video?.templates??[];
    return field('分镜模板',select('template',templates.map(t=>[t.id,t.name]),state.template,'required'))+
      industryInputs(pack,profiles,assets,state,true);}
  const stored=entry.industryInput??entry.configuration?.industryInput??entry.configuration??{};
  const state={...stored,profileId:entry.profileId,template:entry.configuration.template};
  const titleKey=pack.definition.titleKey??pack.definition.slots.texts[0].key;
  if(!state.slots&&entry.title)state.slots={[titleKey]:entry.title};
  const firstRole=pack.definition.slots.assets?.[0];
  if(entry.revision&&!state.assetSlots&&firstRole&&(firstRole.required||firstRole.min)){
    state.assetSlots={[firstRole.key]:[...new Set((entry.configuration.shots??[]).map(s=>s.assetId).filter(Boolean))].slice(0,firstRole.max??6)};
  }
  return {html:prefix+(archived?notice('原模板已下线，请重新选择后保存。'):'')+'<div data-board-fields>'+body(state)+'</div>',
    bind(node){if(node)node.elements.boardPack.onchange=()=>{pack=picks.find(p=>p.id===node.elements.boardPack.value);
      node.querySelector('[data-board-fields]').innerHTML=body({});};},
    read:data=>{const values=industryValues(pack,data,data.getAll('assetId').filter(Boolean));
      if(old&&pack.id===initialId)delete values.packId;
      return values;}};
}
