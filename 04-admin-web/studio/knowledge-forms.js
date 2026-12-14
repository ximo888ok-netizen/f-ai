import { field, form, input, textarea, select, h, notice } from './live-ui.js';
import { customerScopeField, readCustomerScope } from './live-knowledge-tools.js';

export const createBaseForm = () => form('new-base',field('知识库名称',input('name','required maxlength="120"'))+
  field('用途',select('purpose',[['customer','客服答疑'],['creation','图片、视频与模板创作'],['general','通用 · 客服与创作']],'customer')), '创建知识库');

export function uploadDocumentForm(products,review=false) {
  return form('add-doc',field('文档标题',input('name','maxlength="200" placeholder="导入文件时可留空"'))+
    field('分类',input('category','maxlength="100"'))+customerScopeField(products)+
    field('正文',textarea('content','maxlength="200000" rows="4" placeholder="在此粘贴正文，或从下方选择文件"'))+
    field('导入文件 · 最多 5 份',input('file','type="file" multiple accept=".txt,.md,.csv,.pdf,.docx,.xlsx,.png,.jpg,.jpeg"'))+
    notice('文本可直接保存。PDF、Word、Excel 限 200 KB，图片限 700 KB。点击后传至本企业云端解析，核对文字后再保存。')+
    '<div data-kb-review></div>'+
    field('保存方式',select('publication',[...(review?[]:[['published','直接发布']]),['draft','仅保存草稿'],['pending','提交审核']],review?'pending':'published'))+
    field('到期时间 · 留空长期有效',input('expiry','type="datetime-local"')), '继续');
}
async function extract(ctx,file){
  const plain=/\.(txt|md|csv)$/i.test(file.name);
  const ocr=/\.(png|jpg|jpeg)$/i.test(file.name);
  if(file.size>(plain?800000:ocr?716800:204800))throw new Error('文件过大，请拆分后重试。');
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(plain){
    try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    catch{throw new Error('请将文本另存为 UTF-8 后重试。');}
  }
  let encoded='';
  for(let i=0;i<bytes.length;i+=16384)encoded+=String.fromCharCode(...bytes.subarray(i,i+16384));
  const result=await ctx.api(ocr?'/v1/knowledge/recognize':'/v1/agent/extract',{method:'POST',body:{name:file.name,dataBase64:btoa(encoded)}});
  if(result.truncated)throw new Error('文件内容超过完整提取上限，请拆分后重试。');
  return result.text;
}
export async function saveKnowledgeDocument(ctx,endpoint,data){
  const container=document.querySelector('dialog[open] [data-kb-review]')??document.querySelector('[data-kb-review]');
  const node=container.closest('form');
  const files=data.getAll('file').filter(f=>f?.name);
  if(files.length>5)throw new Error('每批最多 5 份。');
  const name=(data.get('name')??'').trim(),content=(data.get('content')??'').trim();
  if(files.length && content)throw new Error('正文和文件请分开提交，避免覆盖已输入的内容。');
  if(!files.length&&!container.children.length&&(!name||!content))throw new Error('请填写文档标题与正文，或选择文件。');
  const chosen=[];
  for(const file of files){
    const value=(await extract(ctx,file)).trim();
    if(!value||Array.from(value).length>200000||value.includes('\0'))throw new Error('正文为空、超长或包含无效字符。');
    chosen.push({name:files.length===1&&name?name:file.name.replace(/\.[^.]+$/,'').slice(0,200),content:value});
  }
  if(chosen.length && (chosen.length>1||!/\.(txt|md|csv)$/i.test(files[0].name))){
    container.innerHTML='<h3>请核对以下 '+chosen.length+' 份文档</h3>'+chosen.map((v,i)=>'<section data-preview>'+
      field('标题 '+(i+1),input('heading','required maxlength="200" value="'+h(v.name)+'"'))+
      field('识别正文',textarea('body','required maxlength="200000" rows="5"',v.content))+'</section>').join('');
    for(const k of ['file','name','content'])node.elements[k].disabled=true;
    node.querySelector('button.primary').textContent='确认并保存';
    container.scrollIntoView({block:'nearest'});
    return false;
  }
  const previews=Array.from(container.querySelectorAll('[data-preview]'));
  const entries=previews.length?previews.map(el=>({name:el.querySelector('input').value.trim(),content:el.querySelector('textarea').value.trim(),el})):chosen.length?chosen:[{name,content}];
  for(const entry of entries){
    if(!ctx.active())return false;
    await ctx.api(endpoint,{method:'POST',body:{name:entry.name,content:entry.content,category:data.get('category')||undefined,
      customerScope:readCustomerScope(data.get('customerScope')),publication:data.get('publication'),expiresAt:data.get('expiry')?new Date(data.get('expiry')).toISOString():null}});
    entry.el?.remove();
  }
  return true;
}
