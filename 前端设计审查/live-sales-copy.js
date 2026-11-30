import { confirmDialog, action, date, field, form, grid, h, input, item, link, list, notice, panel, path, result, retryKey, select, textarea } from './live-ui.js';

const api='/v1/copywriting';
const types={title:'商品标题',bullet:'卖点',detail:'详情文案',script:'短视频脚本'};
const platforms={pinduoduo:'拼多多',taobao:'淘宝',tmall:'天猫',douyin:'抖店',amazon:'亚马逊'};
const keyTypes={core:'核心',attribute:'属性',scene:'场景',audience:'人群',longtail:'长尾'};
const statuses={passed:'通过',published:'已登记发布',blocked:'拦截',duplicate:'重复'};
const reasons={too_long:'超出平台长度',core_keyword:'核心关键词需出现一次',customer_concerns_missing:'尚未逐项回应顾客疑虑',similarity:'与同批或近期发布文案相似'};
const lines=value=>value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
const value=(name,n,min=0)=>input(name,'type="number" min="'+min+'" max="2147483647" value="'+h(n)+'" '+(name==='rankPos'?'':'required'));
const percent=n=>new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:2}).format(n);

export const salesCopyPane=()=>'<div data-sales-copy>'+notice('正在读取商品资料…')+'</div>';

function variantCard(variant) {
  const clean=['passed','published'].includes(variant.status);
  const matches=variant.review?.hits?.map(hit=>hit.word).join('、') || '';
  const labels=[statuses[variant.status],variant.isWin?'该批最佳':'',matches&&'命中 '+matches,reasons[variant.review?.reason]].filter(Boolean);
  const heading=labels.join(' · ');
  const tools=variant.editable !== false && clean ?
    action('保存为草稿','sales-copy-draft',variant.id)+
      (variant.status==='passed'?action('登记已发布','sales-copy-published',variant.id):'') : '';
  const counters=variant.status==='published'?
    '<p>'+h('曝光 '+(variant.impressions ?? '—')+' · 点击 '+(variant.clicks ?? '—')+' · 订单 '+(variant.orders ?? '—')+
      ' · CTR '+percent(variant.ctr)+' · CVR '+percent(variant.cvr))+'</p>':'';
  const feedback=variant.editable !== false && variant.status==='published'?'<details><summary>录入累计表现</summary>'+
    form('sales-feedback-'+variant.id,field('曝光',value('impressions',variant.impressions ?? 0))+
      field('点击',value('clicks',variant.clicks ?? 0))+field('订单',value('orders',variant.orders ?? 0))+
      field('搜索位次（选填）',value('rankPos',variant.rankPos,1)),'保存表现')+'</details>':'';
  const format=variant.review?.suggestions?.length ? notice('改写建议 '+variant.review.suggestions.map(value=>value.word+' → '+value.replacement).join('、')):'';
  return item(heading,'',result(variant.text)+format+counters+tools+feedback);
}

export async function bindSalesCopy(ctx) {
  const host=document.querySelector('[data-sales-copy]');
  if (!host) return;
  // Products and categories are the workspace catalog used by both workbenches.
  const [products,categories,lexicon,brands,models]=await Promise.all([
    ctx.all('/v1/studio/products'),ctx.all('/v1/studio/categories'),ctx.api(api+'/lexicon'),
    ctx.manager?ctx.api(api+'/brands'):null,ctx.api('/v1/models?capabilityId=copywriting.generate'),
  ]);
  if (!ctx.active()) return;
  if (!products.length) {
    host.innerHTML=panel('商品文案方案',notice('先在商品库建一条商品记录，再生成可追踪的文案。')+link('打开商品库','products'));
    return;
  }
  const productOptions=products.map(product=>[product.id,product.sku+' · '+product.name]);
  const fromVoc=ctx.args[0]==='sales' && productOptions.some(([id])=>id===ctx.args[1])?ctx.args[1]:undefined;
  const generator=form('sales-copy',field('商品',select('productId',productOptions,fromVoc))+
    field('文案类型',select('kind',Object.entries(types)))+field('平台',select('platform',Object.entries(platforms)))+
    field('生成方式',select('generation',[['offline','离线生成'],...(models.items.length?[['model','使用已配置的文字模型']]:[])]))+
    (models.items.length?field('文字模型',select('modelId',[['','使用默认文字模型'],...models.items.map(model=>[model.id,model.name || model.model])])):'')+
    field('已核实的商品属性（每行一项）',textarea('attributes','maxlength="1215"'))+
    field('待校验原稿（可选）',textarea('seed','maxlength="4000"')),'生成多版本');
  const wordInputs=categories.length?field('类目',select('categoryId',categories.map(category=>[category.id,category.name])))+
    field('关键词（每行填写 词语,类型,搜索量）',textarea('keywordRows','data-sales-keywords maxlength="15000"'))+
    notice('类型可填 '+Object.values(keyTypes).join('、')):'';
  host.innerHTML=grid(panel('商品文案方案',generator+notice('规则词库 '+lexicon.version+' · '+Object.values(lexicon.counts).reduce((a,b)=>a+b,0)+' 条')),
    panel('版本与归因',form('sales-report',field('商品',select('productId',productOptions,fromVoc)),'查看历史与效果')+'<div data-sales-report aria-live="polite"></div>'))+
    '<div data-sales-results aria-live="polite"></div>'+
    (ctx.manager?'<details><summary>品牌与类目关键词</summary>'+grid(panel('已授权品牌',form('sales-brands',
      field('每行一个授权品牌',textarea('brands','maxlength="8100"',brands.brands.join('\n'))),'保存品牌')),
    wordInputs?panel('类目选词库',form('sales-keywords',wordInputs,'保存关键词')):'')+'</details>':'');
  const output=host.querySelector('[data-sales-results]');
  const report=host.querySelector('[data-sales-report]');
  const reportProduct=host.querySelector('[data-form="sales-report"] [name=productId]');
  const generation=host.querySelector('[data-form="sales-copy"]');
  const model= generation.elements.modelId;
  if (model) {
    const sync=()=>{model.disabled=generation.elements.generation.value!=='model';};
    generation.elements.generation.addEventListener('change',sync);
    sync();
  }
  let reportVersion=0;
  const key=retryKey();
  async function readReport(productId) {
    const sequence=++reportVersion;
    report.textContent='正在读取归因…';
    const performance=await ctx.api(api+'/report?productId='+path(productId));
    if (!ctx.active() || sequence!==reportVersion) return;
    report.innerHTML=list(performance.templateRank.filter(template=>template.winRate>0),
      template=>item(template.label,'使用优先权 '+percent(template.winRate)),'录入发布后的数据即可更新模板优先级。')+
      list(performance.batches,campaign=>'<details><summary>'+h(types[campaign.kind]+' · '+platforms[campaign.platform]+' · '+date(campaign.createdAt))+
        '</summary>'+list(campaign.variants,variantCard)+'</details>','暂无生成历史。');
    bindFeedback(report,productId);
  }
  function bindFeedback(section,productId) {
    for (const entry of section.querySelectorAll('form[data-form^="sales-feedback-"]')) {
      entry.onsubmit=async event=>{
        event.preventDefault();
        event.stopPropagation();
        const data=new FormData(entry), submit=entry.querySelector('button');
        if (submit.disabled) return;
        submit.disabled=true;
        try {
          await ctx.api(api+'/feedback',{method:'POST',body:{variantId:entry.dataset.form.slice('sales-feedback-'.length),
            impressions:Number(data.get('impressions')),clicks:Number(data.get('clicks')),orders:Number(data.get('orders')),
            ...(data.get('rankPos')?{rankPos:Number(data.get('rankPos'))}:{})}});
          if (ctx.active()) {ctx.notify('数据已记录');await readReport(productId);}
        } catch (error) {ctx.notify(error.message);} finally {submit.disabled=false;}
      };
    }
  }
  ctx.submit('sales-copy',async data=>{
    const input={productId:data.get('productId'),kind:data.get('kind'),platform:data.get('platform'),generation:data.get('generation'),
      attributes:lines(data.get('attributes')),...(data.get('seed').trim()?{seed:data.get('seed').trim()}:{}),
      ...(data.get('generation')==='model' && data.get('modelId')?{modelId:data.get('modelId')}:{})};
    if(input.attributes.length>15 || input.attributes.some(line=>line.length>80)) throw new Error('请填写最多 15 项已核实属性，每项不超过 80 字。');
    output.textContent='正在生成并复检多版本…';
    let response;
    try {response=await ctx.api(api+'/generate',{method:'POST',body:{...input,requestKey:key(input)}});}
    catch(error) {if(ctx.active())output.textContent='生成未完成，可修改配置或重试。';throw error;}
    if (!ctx.active()) return;
    key(null);
    reportProduct.value=input.productId;
    output.innerHTML=panel('本批文案',notice(response.partial?'通过版本不足三条，请核对商品资料或关键词。':'可将通过的版本保存到文案草稿。')+
      (response.concerns.length?notice('本批已考虑的顾客疑虑 '+response.concerns.map(entry=>entry.tag+' '+entry.hits+' 次').join('、')):'')+
      list(response.variants,variantCard,'本次没有通过的版本。')+
      (response.blocked.length?'<details><summary>拦截与重复记录 '+response.blocked.length+' 条</summary>'+list(response.blocked,variantCard)+'</details>':''));
    await readReport(input.productId);
  });
  ctx.submit('sales-report',async data=>readReport(data.get('productId')));
  host.addEventListener('click',async event=>{
    const control=event.target.closest('[data-sales-copy-draft],[data-sales-copy-published]');
    if (!control || control.disabled || !ctx.active()) return;
    const id=control.dataset.salesCopyDraft ?? control.dataset.salesCopyPublished;
    control.disabled=true;
    try {
      if (control.dataset.salesCopyDraft) {
        const saved=await ctx.api(api+'/variants/'+path(id)+'/draft',{method:'POST'});
        if(ctx.active()) {
          control.insertAdjacentHTML('afterend',link('打开已保存的文案','copy-drafts/'+saved.id));
          control.remove();
        }
      } else {
        if (!await confirmDialog('登记已发布文案','请确认你已使用这个版本发布，后续可录入曝光、点击和订单数据。','确认已发布')) return;
        await ctx.api(api+'/variants/'+path(id)+'/mark-published',{method:'POST'});
        if (ctx.active()) {
          output.querySelector('[data-sales-copy-published="'+id+'"]')?.remove();
          await readReport(reportProduct.value);
        }
      }
    } catch (error) {if(ctx.active())ctx.notify(error.message);}
    finally {control.disabled=false;}
  });
  ctx.submit('sales-brands',async data=>{
    await ctx.api(api+'/brands',{method:'PUT',body:{brands:lines(data.get('brands'))}});
    ctx.notify('授权品牌已保存');
  });
  const keyForm=host.querySelector('[data-form="sales-keywords"]');
  if (keyForm) {
    let sequence=0;
    const picker=keyForm.elements.categoryId, editor=keyForm.elements.keywordRows;
    async function load() {
      const token=++sequence;
      const active=picker.value;
      editor.disabled=true;
      keyForm.querySelector('button').disabled=true;
      try {
        const response=await ctx.api(api+'/keywords/'+path(active));
        if (ctx.active() && token===sequence) editor.value=response.items.map(item=>[item.word,keyTypes[item.kind],item.volume].join(',')).join('\n');
      } finally {
        if (ctx.active() && token===sequence) {editor.disabled=false;keyForm.querySelector('button').disabled=false;}
      }
    }
    picker.addEventListener('change',()=>load().catch(error=>ctx.notify(error.message)));
    ctx.submit('sales-keywords',async data=>{
      const items=lines(data.get('keywordRows')).map(line=>{
        const [word,type,score,...extra]=line.split(/[,，]/).map(value=>value.trim());
        const kind=Object.keys(keyTypes).find(key=>keyTypes[key]===type);
        if (!word || !kind || !/^\d+$/.test(score || '') || extra.length) throw new Error('关键词格式为 词语,类型,搜索量。');
        return {word,kind,volume:Number(score)};
      });
      await ctx.api(api+'/keywords/'+path(data.get('categoryId')),{method:'PUT',body:{items}});
      ctx.notify('类目关键词已保存');
    });
    await load();
  }
}
