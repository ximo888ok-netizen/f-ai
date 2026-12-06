import { action, date, field, h, input, item, list, notice, select, textarea, uid } from './live-ui.js';
import { settingsScope } from './live-settings-directory.js';
import { describeError } from './studio-errors.js';

export function feedbackFields(enterprise) {
  return '<form class="live-form" data-form="feedback">'+
    field('类别',select('category',[['issue','使用问题'],['suggestion','功能建议']]))+
    field('问题描述',textarea('message','required maxlength="10000" rows="5" placeholder="发生了什么？你希望看到怎样的结果？"'))+
    '<output data-message-count>0/10000</output>'+
    field('添加截图',input('screenshots','type="file" accept="image/png,image/jpeg,image/webp" multiple'))+
    '<output data-image-count>0/6</output><div class="settings-shots" data-shot-list></div>'+
    field('附上服务与数据库状态',input('diagnostic','type="checkbox" checked'))+
    notice('诊断报告仅包含服务和数据库的可用状态。')+
    (enterprise?field('发给商家，允许本企业管理员查看和回复',input('share','type="checkbox"')):'')+
    '<div class="live-row"><button class="plain" type="button" data-test-feedback disabled>智能诊断</button>'+
    '<button class="primary" type="submit" disabled>提交反馈</button></div>'+
    '<output data-diagnosis role="status"></output><output data-feedback-status role="status"></output></form>';
}

export function feedbackHistory(records) {
  return list(records, record=>item(record.category==='issue'?'使用问题':'功能建议',
    date(record.createdAt)+' · '+(record.sharedWithMerchant?'已发给商家':'仅本人可见'),
    notice(record.message)+(record.merchantReply?'<p><strong>商家回复</strong> · '+h(date(record.repliedAt))+'</p>'+notice(record.merchantReply):'')+
    (record.screenshotCount||record.hasDiagnostic?action('查看附件与诊断','feedback-evidence',record.id)+'<div data-evidence></div>':'')), '暂无反馈。');
}

async function readDiagnostic(ctx) {
  const [service,db]=await Promise.allSettled(['/health','/ready'].map(url=>ctx.api(url,{auth:false})));
  return {service:service.status==='fulfilled'&&service.value.status==='ok'?'ok':'unavailable',
    database:db.status==='fulfilled'&&db.value.status==='ready'?'ready':'unavailable'};
}
const reportText=report=>'服务'+(report.service==='ok'?'可用':'不可用')+' · 数据库'+(report.database==='ready'?'就绪':'未就绪');

export function feedbackEvidence({ diagnostic, screenshots }) {
  return (diagnostic ? notice(reportText(diagnostic)) : '') + screenshots.map((image, index) =>
    '<img class="settings-screenshot" alt="反馈截图 ' + (index + 1) + '" src="data:image/jpeg;base64,' + h(image) + '">').join('');
}

async function screenshot(file) {
  if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size>8*1024*1024) throw Error('请选择小于 8 MiB 的 PNG、JPEG 或 WebP 图片。');
  const bitmap=await createImageBitmap(file);
  try {
    const canvas=document.createElement('canvas');
    const proportion=Math.min(1,1280/Math.max(bitmap.width,bitmap.height));
    canvas.width=Math.max(1,Math.round(bitmap.width*proportion));
    canvas.height=Math.max(1,Math.round(bitmap.height*proportion));
    const painter=canvas.getContext('2d');
    painter.fillStyle='#fff';
    painter.fillRect(0,0,canvas.width,canvas.height);
    painter.drawImage(bitmap,0,0,canvas.width,canvas.height);
    for(const quality of [.83,.65,.46,.30]) {
      const encoded=canvas.toDataURL('image/jpeg',quality).split(',')[1];
      if(encoded.length<=122880)return encoded;
    }
    throw Error('截图压缩后仍然过大，请先裁剪需要反馈的区域。');
  } finally {bitmap.close();}
}

export function bindFeedback(ctx, initial) {
  const scope=settingsScope();
  const form=scope.querySelector('[data-form=feedback]');
  const history=scope.querySelector('[data-feedback-history]');
  const message=form.elements.message, upload=form.elements.screenshots, status=form.querySelector('[data-feedback-status]');
  const diagnose=form.querySelector('[data-test-feedback]'), send=form.querySelector('[type=submit]');
  let images=[],records=initial,report=null,busy=false,lastKey='',lastId;
  const refresh=()=>{
    const empty=!message.value.trim();
    diagnose.disabled=busy||empty;
    send.disabled=busy||!message.value.length;
    form.querySelector('[data-message-count]').textContent=message.value.length+'/10000';
    form.querySelector('[data-image-count]').textContent=images.length+'/6';
    form.querySelector('[data-shot-list]').innerHTML=images.map((img,i)=>
      '<figure><img src="data:image/jpeg;base64,'+img+'" alt="截图 '+(i+1)+'">'+action('移除截图 '+(i+1),'remove-shot',i)+'</figure>').join('');
  };
  message.addEventListener('input',refresh);
  upload.addEventListener('change',async()=>{
    const files=[...upload.files];
    upload.value='';
    if(images.length+files.length>6){status.textContent='最多可附上六张截图。';return;}
    busy=upload.disabled=true;refresh();
    try {images.push(...await Promise.all(files.map(screenshot)));status.textContent='';}
    catch(error){status.textContent=describeError(error);}
    finally{busy=upload.disabled=false;refresh();}
  });
  form.querySelector('[data-shot-list]').addEventListener('click',event=>{
    const remove=event.target.closest('[data-remove-shot]');
    if(!busy && remove){images.splice(Number(remove.dataset.removeShot),1);refresh();}
  });
  diagnose.addEventListener('click',async()=>{
    busy=true;refresh();
    try {report=await readDiagnostic(ctx);form.querySelector('[data-diagnosis]').textContent=reportText(report);}
    finally {busy=false;refresh();}
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(busy)return;
    if(!message.value.trim()){status.textContent='请填写反馈内容。';message.focus();return;}
    busy=true;
    const fields=[...form.elements].filter(el=>el.matches('input,textarea,select'));
    fields.forEach(el=>{el.disabled=true;});refresh();
    status.textContent='正在提交…';
    try {
      if(form.elements.diagnostic.checked)report??=await readDiagnostic(ctx);
      const payload={category:form.elements.category.value,message:message.value.trim(),screenshots:images,
        ...(form.elements.diagnostic.checked?{diagnostic:report}:{}), ...(form.elements.share?.checked?{sharedWithMerchant:true}:{})};
      const fingerprint=JSON.stringify(payload);
      if(lastKey!==fingerprint){lastKey=fingerprint;lastId=uid();}
      const saved=await ctx.api('/v1/feedback',{method:'POST',body:{...payload,id:lastId}});
      if(!ctx.active())return;
      records=[saved,...records.filter(record=>record.id!==saved.id)].slice(0,10);
      history.innerHTML=feedbackHistory(records);
      lastKey='';images=[];report=null;form.reset();
      form.querySelector('[data-diagnosis]').textContent='';
      status.textContent='反馈已提交。';
    } catch(error){if(ctx.active())status.textContent=describeError(error);}
    finally {fields.forEach(el=>{el.disabled=false;});busy=false;refresh();}
  });
  history.addEventListener('click',async event=>{
    const trigger=event.target.closest('[data-feedback-evidence]');
    if(!trigger)return;
    const host=trigger.nextElementSibling;
    if(host.childElementCount){host.replaceChildren();return;}
    trigger.disabled=true;
    try {
      const details=await ctx.api('/v1/feedback/'+encodeURIComponent(trigger.dataset.feedbackEvidence)+'/evidence');
      host.innerHTML=feedbackEvidence(details);
    }catch(error){host.textContent=describeError(error);}
    finally{trigger.disabled=false;}
  });
  refresh();
}
