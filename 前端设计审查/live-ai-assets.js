import { action, date, h, heading, link, path } from './live-ui.js';
import { studioIcon } from './studio-icons.js';
import { assetPreview } from './live-asset-preview.js';
import { downloadAsset } from './live-files.js';
import { describeError } from './studio-errors.js';

const filters = [['all','全部'],['image','图片'],['video','视频']];
const pageSize = 18;
const route = (kind, page) => 'library' + (kind === 'all' && !page ? '' : '/' + kind + (page ? '/' + page : ''));

function workCard(work) {
  const image = work.kind === 'image';
  const type = image ? '图片' : '视频';
  const file = work.assetId, id = path(file ?? work.taskId);
  const preview = file && image ? '<div data-image-preview="' + id + '"></div>'
    : file ? '<button class="smallbtn" type="button" data-play="' + id + '">播放视频</button>'
      : studioIcon(work.kind) + '<span>供应商' + type + '</span>';
  const external = !file && /^https:\/\//i.test(work.url ?? '') ?
    '<a class="smallbtn" href="' + h(work.url) + '" target="_blank" rel="noopener noreferrer">打开供应商成品</a>' : '';
  return '<article class="card ai-work" data-ai-work="' + h(work.kind) + '"><div class="ai-work-preview">' + preview + '</div>' +
    '<div class="ai-work-info"><h2>' + h(work.title) + '</h2><p class="live-muted">' + type + ' · ' + h(work.source) +
    ' · ' + h(date(work.createdAt)) + '</p>' + (!file ? '<p class="live-muted">供应商链接可能到期。</p>' : '') +
    '<div class="live-row">' + (file ? link('文件详情','assets/'+id) + action('下载文件','download-work',file) : external) +
    (work.taskId ? link('生成任务','tasks/'+path(work.taskId)) : '') + '</div></div></article>';
}

export async function aiAssets(ctx) {
  const kind = filters.some(([key]) => key === ctx.args[0]) ? ctx.args[0] : 'all';
  const page = /^\d{1,5}$/.test(ctx.args[1] ?? '') ? Math.min(Number(ctx.args[1]),Math.floor(1000000/pageSize)) : 0;
  const query = new URLSearchParams({limit:String(pageSize+1),offset:String(page*pageSize)});
  if (kind !== 'all') query.set('kind',kind);
  const {items} = await ctx.api('/v1/assets/generated?'+query);
  if (!ctx.active()) return;
  const works = items.slice(0,pageSize);
  const tabs = filters.map(([key,label]) => '<a class="smallbtn" href="#' + route(key,0) + '"' +
    (kind===key ? ' aria-current="page"' : '') + (key==='all' ? '' : ' aria-label="仅'+label+'"') + '>'+label+'</a>').join('');
  const empty = page ? '这一页没有作品。' : kind==='all' ? '还没有生成的图片或视频。' : '还没有生成的' + (kind==='image'?'图片':'视频') + '。';
  ctx.html(heading('AI资产','当前工作区中，你生成的图片和视频会自动记录在这里。') +
    '<div class="live-row ai-assets-toolbar"><nav class="quick-mode-switch" aria-label="作品类型">'+tabs+'</nav>' +
    '<button class="smallbtn" type="button" data-refresh-works>刷新</button>' + link('工作区素材','assets') + link('资料库','resources/directory') + '</div>' +
    (works.length ? '<div class="ai-works-grid">'+works.map(workCard).join('')+'</div>' :
      '<section class="card ai-works-empty"><p>'+empty+'</p><div class="live-row">' +
      (page ? link('返回第一页',route(kind,0)) : link('生成图片','desk/image')+link('生成视频','desk/video'))+'</div></section>') +
    '<div class="live-row ai-works-pages">'+(page ? link('上一页',route(kind,page-1)) : '')+
    (items.length>pageSize && (page+1)*pageSize<=1000000 ? link('下一页',route(kind,page+1)) : '')+'</div>');
  ctx.click('refresh-works',() => ctx.reload());
  ctx.click('download-work',id=>downloadAsset(ctx,id,works.find(work=>work.assetId===id).name));
  const observer = new IntersectionObserver(entries => {
    for (const {target,isIntersecting} of entries) if (isIntersecting && ctx.active()) {
      observer.unobserve(target);
      void assetPreview(ctx,target)(target.dataset.imagePreview,target.closest('article').querySelector('h2').textContent);
    }
  });
  document.querySelectorAll('#main [data-image-preview]').forEach(node=>observer.observe(node));
  ctx.signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  ctx.click('play',async (id,button) => {
    const holder=button.parentElement;
    try {
      const response=await ctx.api('/v1/assets/'+path(id)+'/content',{raw:true});
      const blob=await response.blob();
      if (!ctx.active()) return;
      const url=URL.createObjectURL(blob), player=document.createElement('video');
      ctx.signal.addEventListener('abort',()=>URL.revokeObjectURL(url),{once:true});
      player.controls=true;player.playsInline=true;player.src=url;
      player.setAttribute('aria-label',holder.closest('article').querySelector('h2').textContent);
      player.addEventListener('error',()=>{holder.replaceChildren(button);ctx.notify('视频暂时无法播放，可打开文件详情查看。','error');},{once:true});
      holder.replaceChildren(player);
      await player.play().catch(()=>{ /* Native controls allow manual playback. */ });
    } catch(error){if(ctx.active())ctx.notify(describeError(error),'error');}
  });
}
