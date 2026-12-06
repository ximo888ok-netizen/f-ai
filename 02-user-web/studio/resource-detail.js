import { action, confirmDialog, date, field, form, h, heading, input, link, notice, path, textarea } from './live-ui.js';
import { downloadFile } from './live-files.js';

export async function resourceDetail(ctx,id) {
  const endpoint='/v1/resources/'+path(id);
  const entry=await ctx.api(endpoint);
  if(entry.kind==='folder') {ctx.go('resources/directory/folder/'+path(id));return;}
  await ctx.api(endpoint+'/mark',{method:'PUT',body:{opened:true}});
  const textual=entry.kind==='file' && ['md','txt','csv','html'].includes(entry.format) && entry.sizeBytes<=200000;
  const content=textual?await (await ctx.api(endpoint+'/content',{raw:true})).text():null;
  if(!ctx.active())return;
  const back='resources/directory'+(entry.parentId?'/folder/'+path(entry.parentId):'');
  const shareText=entry.shared?'工作区成员可读':'仅自己可读';
  ctx.html('<section class="resource-directory">'+link('返回资料库',back)+heading(entry.name)+
    '<section class="card live-panel"><p>'+h([entry.ownerName,shareText,date(entry.updatedAt)].join(' · '))+'</p>'+
    '<div class="live-row">'+(entry.kind==='link'?'<a class="primary" href="'+h(entry.url)+'" target="_blank" rel="noopener noreferrer">打开网页</a>':action('下载文件','download-resource'))+
    action(entry.favorite?'取消收藏':'收藏','favorite-resource')+action('复制资料链接','copy-resource')+
    link('添加到助理对话','chat/new/resource/'+path(id))+'</div>'+
    (entry.kind==='link'?notice(entry.url):notice(Math.ceil(entry.sizeBytes/1024)+' KiB · '+entry.format.toUpperCase()))+'</section>'+
    (content!==null?'<section class="card live-panel"><h2>正文</h2><pre class="live-result">'+h(content)+'</pre></section>':'')+
    (entry.owned?'<details class="card live-panel"><summary>编辑与共享</summary>'+
      form('edit-resource',field('名称',input('name','required maxlength="200" value="'+h(entry.name)+'"'))+
        (textual?field('正文',textarea('content','aria-label="正文" maxlength="200000"',content)):'')+
        (ctx.enterprise?field('共享给当前工作区成员',input('shared','type="checkbox" '+(entry.shared?'checked':''))):''))+
      (entry.kind==='file'&&!textual?form('replace-resource',field('选择同类型文件，替换此版本',input('file','type="file" required')),'上传新版本'):'')+
      action('删除资料','delete-resource')+'</details>':'')+'</section>');
  ctx.click('download-resource',()=>downloadFile(ctx,endpoint+'/content',entry.name));
  ctx.click('favorite-resource',async()=>{await ctx.api(endpoint+'/mark',{method:'PUT',body:{favorite:!entry.favorite}});ctx.reload();});
  ctx.submit('replace-resource',async data=>{
    const file=data.get('file');
    if(file.size>8*1024*1024)throw new Error('文件不能超过 8 MiB。');
    if(entry.format!=='other' && !file.name.toLowerCase().endsWith('.'+entry.format))throw new Error('请选择与原文件同类型的新版本。');
    const dataBase64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(new Error('读取文件失败。'));reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(file);});
    await ctx.api(endpoint,{method:'PATCH',body:{revision:entry.revision,dataBase64}});ctx.reload();
  });
  ctx.click('copy-resource',async()=>{
    const url=new URL(location.pathname,location.origin);url.hash='resources/directory/open/'+path(ctx.workspace.id)+'/'+path(id);
    await navigator.clipboard.writeText(url.href);ctx.notify('已复制资料链接。');
  });
  ctx.submit('edit-resource',async data=>{
    await ctx.api(endpoint,{method:'PATCH',body:{revision:entry.revision,name:data.get('name'),...(textual&&{content:data.get('content')}),
      ...(ctx.enterprise&&{shared:data.has('shared')})}});ctx.reload();
  });
  ctx.click('delete-resource',async()=>{
    if(await confirmDialog('删除资料','删除「'+entry.name+'」？','删除','取消',{focusCancel:true})){
      await ctx.api(endpoint,{method:'DELETE'});ctx.go(back);
    }
  });
}
