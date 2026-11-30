import { field, form, grid, h, input, item, link, list, notice, panel, path, result, select, textarea } from './live-ui.js';

const root='/v1/customer-service';
const flags={low:'低风险',mid:'需复核',high:'高风险'};
const sampleReasons={withdraw:'撤回',edit:'人工修正',qc_fail:'质检拦截'};
const lines=value=>value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
export const customerScenePane=()=>'<div data-customer-scenes>'+notice('正在读取场景库…')+'</div>';

function sceneEditor(card,products) {
  return form('scene-card-'+card.intent,(!card.version?field('场景编号（小写字母开头）',input('intent','required pattern="[a-z][a-z0-9_-]{0,63}"')):'')+
    field('名称',input('label','required maxlength="100" value="'+h(card.label)+'"'))+
    field('触发词（每行一条）',textarea('keywords','required maxlength="2430"',(card.keywords ?? []).join('\n')))+
    field('标准答案',textarea('answer','required maxlength="2000"',card.answer))+
    field('备选话术（每行一条）',textarea('variants','maxlength="8004"',(card.variants ?? []).join('\n')))+
    field('关联商品',select('productId',[['','工作区通用'],...products.map(product=>[product.id,product.sku+' · '+product.name])],card.productId ?? ''))+
    field('技能组',input('skillGroup','required pattern="[a-z][a-z0-9_-]{0,63}" value="'+h(card.skillGroup ?? 'general')+'"'))+
    field('风险等级',select('risk',Object.entries(flags),card.risk ?? 'low'))+
    field('回复方式',select('mode',[['auto','允许自动'],['suggest','只给坐席建议']],card.mode ?? 'suggest'))+
    field('亮灯提醒',select('needLight',[['false','按规则'],['true','始终亮灯']],String(card.needLight ?? false)))+
    field('状态',select('enabled',[['true','启用'],['false','停用']],String(card.enabled ?? true))),'保存场景卡');
}

export async function bindCustomerScenes(ctx,products) {
  const host=document.querySelector('[data-customer-scenes]');
  if (!host) return;
  async function render() {
    const [scenes,quality,samples]=await Promise.all([ctx.api(root+'/scenes'),
      ctx.manager?ctx.api(root+'/quality'):null,
      ctx.manager?ctx.api(root+'/training-samples?status=pending&limit=100'):null]);
    if (!ctx.active()) return;
    const cards=new Map(scenes.items.map(card=>[card.intent,card]));
    const create={intent:'new',version:0};
    const settings=ctx.manager?panel('路由与质检',form('scene-policy',
      field('自动回复阈值（0 到 1，1 为全部转人工）',input('threshold','type="number" step="0.001" min="0" max="1" required value="'+h(scenes.autoReplyThreshold)+'"')),
      '保存路由阈值')+notice('已检查 '+quality.checkedReplies+' / '+quality.assistantReplies+' 条自动回复，质检拦截 '+quality.qualityHolds+' 次。')):'';
    const voc=panel('顾客关心的问题',form('scene-voc',field('商品',select('productId',[['','所有商品'],...products.map(product=>[product.id,product.sku+' · '+product.name])]))+
      field('最少出现次数',input('minHits','type="number" min="1" max="1000000" required value="1"')),'查询顾客反馈')+'<div data-scene-voc-result aria-live="polite"></div>');
    const kb=panel('场景知识库',(ctx.manager?'<details><summary>新增商品场景</summary>'+sceneEditor(create,products)+'</details>':'')+
      list(scenes.items,card=>'<details><summary>'+h(card.label+' · '+flags[card.risk]+' · v'+card.version+(card.enabled?'':' · 已停用'))+
        '</summary>'+notice(card.keywords.join('、'))+(ctx.manager?sceneEditor(card,products):result(card.answer))+'</details>'));
    const training=ctx.manager?panel('待审核训练样本',list(samples.items,sample=>{
      const card=cards.get(sample.sceneId);
      return '<details><summary>'+h(sampleReasons[sample.reason]+' · '+(card?.label ?? '知识库回答'))+'</summary>'+
        item('买家原问题','',result(sample.buyerText))+item('原建议','',result(sample.botAnswer))+
        (card?form('scene-approve-'+sample.id,field('审核后的标准话术',
          textarea('answer','required maxlength="2000"',sample.humanAnswer || card.answer)),'批准并更新场景卡'):'')+
        form('scene-reject-'+sample.id,'','关闭样本')+'</details>';
    },'暂无待审核的样本。')):'';
    host.innerHTML=grid(settings,voc)+grid(kb,training);
    ctx.submit('scene-policy',async data=>{
      await ctx.api(root+'/scenes-policy',{method:'PUT',body:{autoReplyThreshold:Number(data.get('threshold'))}});
      ctx.notify('路由阈值已保存');await render();
    });
    for (const card of [create,...scenes.items]) ctx.submit('scene-card-'+card.intent,async data=>{
      const intent=card.version?card.intent:data.get('intent').trim();
      if (intent==='new') throw new Error('请使用一个有业务含义的场景编号。');
      await ctx.api(root+'/scenes/'+path(intent),{method:'PUT',body:{
        version:card.version,label:data.get('label').trim(),keywords:lines(data.get('keywords')),answer:data.get('answer').trim(),
        variants:lines(data.get('variants')),mode:data.get('mode'),risk:data.get('risk'),skillGroup:data.get('skillGroup').trim(),
        enabled:data.get('enabled')==='true',needLight:data.get('needLight')==='true',productId:data.get('productId') || null,
      }});
      ctx.notify('场景卡已保存');await render();
    });
    for (const sample of samples?.items ?? []) {
      const use=(decision,extra)=>ctx.api(root+'/training-samples/'+path(sample.id)+'/review',{method:'POST',body:{decision,...extra}});
      ctx.submit('scene-approve-'+sample.id,async data=>{
        await use('approved',{answer:data.get('answer').trim(),sceneVersion:cards.get(sample.sceneId).version});
        ctx.notify('已更新场景卡版本');await render();
      });
      ctx.submit('scene-reject-'+sample.id,async ()=>{
        await use('rejected');ctx.notify('样本已关闭');await render();
      });
    }
    ctx.submit('scene-voc',async data=>{
      const query=new URLSearchParams({minHits:data.get('minHits')});
      const productId=data.get('productId');
      if(productId)query.set('productId',productId);
      const voc=await ctx.api(root+'/voc?'+query);
      if(ctx.active())host.querySelector('[data-scene-voc-result]').innerHTML=list(voc.items,entry=>item(entry.group+' · '+entry.tag,
        '累计 '+entry.hits+' 次 · 近 '+voc.trendDays+' 个完整日 '+entry.recent+' 次 · 前一周期 '+entry.previous+' 次'))+
        (productId?link('为此商品生成文案','copy-review/sales/'+path(productId)):'');
    });
  }
  await render();
}
