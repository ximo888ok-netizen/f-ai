import { field, h, input, select } from './live-ui.js';
import { uploadMedia } from './live-files.js';

const roles = ['主图','场景','细节','包装','模特'];
const imageType = file => ['image/png','image/jpeg'].includes(file.mediaType);
export const eligibleImage = file => imageType(file) && (!file.consentExpiresAt || Date.parse(file.consentExpiresAt) > Date.now());

export function assetStep(assets, library) {
  const available = library.filter(file => eligibleImage(file) && !assets.some(asset => asset.id === file.id));
  return '<div class="pv-columns"><section><h3>添加商品图</h3><div class="pv-drop" data-pv-drop tabindex="0">' +
    '<strong>将图片拖到这里，或粘贴剪贴板图片</strong><span>PNG / JPEG · 单张最多 10 MiB · 最多 20 张</span>' +
    '<label class="smallbtn pv-file">选择图片<input type="file" data-pv-files multiple accept="image/png,image/jpeg"></label>' +
    '<span data-pv-file-count aria-live="polite"></span><button type="button" class="plain" data-pv-clear-files hidden>清空待上传文件</button></div>' +
    '<div class="pv-fields">' + field('素材来源',select('sourceKind',[['own','自行拍摄或制作'],['licensed','已获第三方授权']],'own','data-pv-source')) +
    '<div data-pv-grant hidden>' + field('授权凭证或协议编号',input('grant','maxlength="200"')) +
    field('授权有效至',input('expires','type="datetime-local"')) + '</div></div>' +
    '<button type="button" class="primary" data-pv-upload>上传所选图片</button></section>' +
    '<section><h3>已选素材 <small>'+assets.length+' / 20</small></h3>' +
    field('从工作区素材库添加',select('library',[['',available.length?'选择已可用的商品图…':'没有其他可用图片'],...available.map(f=>[f.id,f.name])],'','data-pv-library')) +
    '<ul class="pv-assets">' + assets.map((a,i)=>'<li><div data-pv-thumb="'+h(a.id)+'"></div><div><strong>'+h(a.name)+'</strong>'+
      select('role',roles.map(r=>[r,r]),a.role,'data-pv-role="'+i+'" aria-label="'+h(a.name)+'的素材角色"')+
      (!library.some(file=>file.id===a.id&&eligibleImage(file))?field('此图不可用，替换所有引用',select('replacement',
        [['','选择工作区图片…'],...library.filter(eligibleImage).map(f=>[f.id,f.name])],'','data-pv-replace="'+i+'"')):'')+'</div>'+
      '<button type="button" class="plain" data-pv-remove="'+i+'" aria-label="移除 '+h(a.name)+'">移除</button></li>').join('') + '</ul>' +
    (!assets.length?'<p class="live-muted">加入商品主图、场景或细节图后，可为每张图设置角色。</p>':'')+'</section></div>';
}

export function bindAssetStep(host, ctx, state, library, {changed,run,show,refresh,getUrl,pending}) {
  const assets = state.board.product.assets;
  const drop = host.querySelector('[data-pv-drop]');
  const filesInput = host.querySelector('[data-pv-files]');
  const source = host.querySelector('[data-pv-source]');
  const selected = pending.files;
  const grant=host.querySelector('[name=grant]'),expires=host.querySelector('[name=expires]');
  source.value=pending.source||'own';grant.value=pending.grant||'';expires.value=pending.expires||'';
  host.querySelector('[data-pv-grant]').hidden=source.value!=='licensed';
  grant.oninput=()=>{pending.grant=grant.value;};expires.oninput=()=>{pending.expires=expires.value;};
  function queue() {
    host.querySelector('[data-pv-file-count]').textContent=selected.map(f=>f.name).join('、');
    host.querySelector('[data-pv-clear-files]').hidden=!selected.length;
  }
  queue();
  host.querySelector('[data-pv-clear-files]').onclick=()=>{selected.length=0;queue();};
  const signal = new AbortController();
  function pick(files) {
    if (host.inert || !host.isConnected) return;
    const added = Array.from(files);
    if (!added.length) return;
    if (assets.length + selected.length + added.length > 20) return show('每份分镜最多使用 20 张商品图。');
    if (added.some(f=>!['image/png','image/jpeg'].includes(f.type) || !f.size || f.size>10*1024**2)) return show('请选择 10 MiB 以内的 PNG 或 JPEG 图片。');
    selected.push(...added);
    queue();
    filesInput.value = '';
    show('');
  }
  function add(file) {
    const role = roles[Math.min(assets.length,2)];
    assets.push({id:file.id,name:file.name,role});
    changed();
  }
  filesInput.onchange = ()=>pick(filesInput.files);
  drop.ondragover = event=>{if(event.dataTransfer.types.includes('Files')) event.preventDefault();};
  drop.ondrop = event=>{event.preventDefault();pick(event.dataTransfer.files);};
  document.addEventListener('paste',event=>{
    const files=event.clipboardData?.files;
    if (files?.length && !event.target.closest?.('dialog,input:not([type=file]),textarea,[contenteditable=true]')) {
      event.preventDefault();pick(files);
    }
  },{signal:signal.signal});
  source.onchange=()=>{pending.source=source.value;host.querySelector('[data-pv-grant]').hidden=source.value!=='licensed';};
  host.querySelector('[data-pv-upload]').onclick=()=>run(async ()=>{
    if (!selected.length) throw new Error('请先选择、拖入或粘贴图片。');
    const licensed=source.value==='licensed';
    const consent=grant.value.trim(), expiry=expires.value;
    if (licensed && (!consent || !(Date.parse(expiry)>Date.now()))) throw new Error('请填写授权凭证和未来的授权到期时间。');
    let count=0;
    try {
      while (selected.length && ctx.active()) {
        const file=selected[0], data=new FormData();
        // Clipboard image names can lack the extension expected by the workspace uploader.
        const name=/\.(png|jpe?g)$/i.test(file.name)?file.name:(file.name||'粘贴图片')+(file.type==='image/png'?'.png':'.jpg');
        data.set('file',file,name);
        data.set('source',licensed?'第三方授权':'自行拍摄或制作');
        data.set('purpose','商品视频工作台');
        if (licensed) { data.set('consentReference',consent);data.set('consentExpiresAt',expiry); }
        const asset=await uploadMedia(ctx,data);
        if (!ctx.active()) return;
        library.unshift(asset); add(asset); selected.shift(); count++;
      }
    } finally {
      if (ctx.active()) refresh();
    }
    show('已上传 '+count+' 张商品图。');
  });
  host.querySelector('[data-pv-library]').onchange=event=>{
    const file=library.find(x=>x.id===event.target.value);
    if (!file || !eligibleImage(file) || assets.some(a=>a.id===file.id)) return;
    if (assets.length+selected.length>=20) return show('已选和待上传的商品图最多共 20 张。');
    add(file);refresh();
  };
  for(const role of host.querySelectorAll('[data-pv-role]')) role.onchange=()=>{assets[Number(role.dataset.pvRole)].role=role.value;changed();};
  for(const replacement of host.querySelectorAll('[data-pv-replace]')) replacement.onchange=()=>{
    const i=Number(replacement.dataset.pvReplace),original=assets[i],file=library.find(f=>f.id===replacement.value&&eligibleImage(f));
    if(!original||!file)return;
    for(const shot of state.board.shots.filter(s=>s.assetId===original.id)){
      shot.assetId=file.id;shot.asset=file.name;delete shot.videoAssetId;
    }
    if(assets.some(a=>a.id===file.id))assets.splice(i,1);
    else assets[i]={id:file.id,name:file.name,role:original.role};
    changed();refresh();show('已替换失效素材及其镜头引用。');
  };
  for(const remove of host.querySelectorAll('[data-pv-remove]')) remove.onclick=()=>{
    const i=Number(remove.dataset.pvRemove);
    if(state.board.shots.some(s=>s.assetId===assets[i].id)) return show('已有镜头使用此图，请先在分镜脚本中更换镜头素材。');
    assets.splice(i,1);changed();refresh();
  };
  for(const thumb of host.querySelectorAll('[data-pv-thumb]')) {
    void getUrl(thumb.dataset.pvThumb).then(url=>{
      if (!url || !thumb.isConnected) return;
      const image=new Image();image.alt='';image.src=url;thumb.replaceChildren(image);
    }).catch(()=>{if(thumb.isConnected) thumb.textContent='预览不可用';});
  }
  return ()=>signal.abort();
}
