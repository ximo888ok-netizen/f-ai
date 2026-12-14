import { registerAgentImage } from './live-agent-actions.js';
import { findImages, findProducts, recentDrafts, recentTasks } from './live-agent-tools.js';
import { safeAgentRoute } from './live-agent-markdown.js';
import { allowedAgentTool } from './live-agent-policy.js';

const clean=value=>value.replace(/^[\s：:“”「」"']+|[\s。！？?！”」"']+$/gu,'').trim();
const taskStates=[['失败','failed'],['取消','cancelled'],['排队','queued'],['执行中','running'],['成功','succeeded'],['已完成','succeeded']];
const standardPages={'生产工作台':'desk','素材库':'assets','商品档案':'products','商品列表':'products',
  '任务记录':'tasks','图片处理':'media/images','商品草稿':'drafts','创作台':'create','我的项目':'projects'};

export function localIntent(raw) {
  const input=raw.replace(/^(?:(?:麻烦你|麻烦|请你|请|帮我|给我)\s*)+/u,'').trim();
  if (/^(?:不要|别|先别|不想|取消)|删除|批量发布|下架|裁切|裁剪|新建.*草稿/.test(input)) return null;
  const open=input.match(/^(?:打开|进入|带我去|前往|切换到)(?:一下)?\s*(.+?)\s*[。！]?$/u);
  if(open)return {action:'open',value:clean(open[1])};
  if (/草稿/.test(input) && /查|看|列|最近|哪些|所有|^草稿$/.test(input)) return {action:'drafts'};
  if (/积分|余额/.test(input) && !/分配|充值|转|如何|怎么/.test(input)) return {action:'balance'};
  if (/任务/.test(input) && /最近|列|查|看|哪些|失败|成功|完成|排队|执行中|取消的|^任务$/.test(input)) {
    return {action:'tasks',value:taskStates.find(([word])=>input.includes(word))?.[1] ?? ''};
  }
  const knowledge=input.match(/^(?:查|搜|搜索|检索|查询)(?:一下)?知识库[：:\s]*(.+)$/u);
  if(knowledge)return {action:'knowledge',value:clean(knowledge[1])};
  const explicit=input.match(/(?:搜索|查询|查找|查看|查|找)(?:一下|下)?(?:我的)?\s*(?:商品|货品|SKU)\s*[：:]?(.*)/iu);
  if(explicit)return {action:'products',value:clean(explicit[1])};
  const natural=input.match(/(?:有哪些|哪些)(.+?)[？?。！]?$/u);
  if(natural && /店里|商品|货品|SKU/.test(input))return {action:'products',value:clean(natural[1]).replace(/^我的|商品$/gu,'')};
  if (/(?:列出|看看|所有|全部)(?:我的|当前)?商品|^商品[清单列表]*$/u.test(input)) return {action:'products',value:''};
  return null;
}

export function pendingShortcut(thread,before=Infinity) {
  const last=thread.messages.findLast(m=>m.sequence<before && m.role==='assistant' && Object.hasOwn(m.content,'shortcut'));
  if(last?.content.cards?.some(c=>!['pending','cancelled'].includes(c.status)))return null;
  return last?.content.shortcut ?? null;
}

export async function shortcutReply(ctx,thread,user,tools,operationId) {
  const input=user.content.text.trim();
  let step=pendingShortcut(thread,user.sequence);
  if(input==='新建商品草稿')return {text:'这份商品草稿叫什么名字？',shortcut:{name:'create_listing_draft',title:''}};
  if(input==='做方形主图')step={name:'resize_image',width:800,height:800};
  if(!step)return null;
  step={...step};
  if(input==='取消')return {text:'已结束当前操作。',shortcut:null};
  if(step.name==='create_listing_draft' && !step.title){
    if(input.length>200)return {text:'草稿标题最多 200 字。',shortcut:step};
    step.title=input;
  }
  const picked=input.match(/^第([1-6])张$/u);
  const image=picked?step.choices?.[Number(picked[1])-1]:
    (input==='使用已上传的主图' || (!step.choices && !['更换主图','选择主图'].includes(input)))?user.content.pictures?.at(-1):null;
  if(image){
    const picture=registerAgentImage(thread,image,'素材库');
    const args={image:picture.ref,...(step.name==='resize_image'?{width:step.width,height:step.height}:{title:step.title})};
    const {card}=await tools.perform({id:operationId,name:step.name,arguments:JSON.stringify(args)},operationId);
    return {text:'请在下方卡片确认。',cards:[card],shortcut:{...step,choices:null,selected:true},pictures:[picture]};
  }
  if(step.selected && !['更换主图','选择主图','做方形主图'].includes(input))return null;
  if(!allowedAgentTool(ctx.chatPreferences,'search_assets'))return {text:'自动检索素材已关闭，请在输入框中选择一张主图。',shortcut:step};
  step.choices=await findImages(ctx);step.selected=false;
  return {text:step.choices.length?'请选择一张商品主图。':'素材库里还没有可用的主图，可以上传 JPEG 或 PNG 图片。',shortcut:step};
}

export async function localAgentReply(ctx,thread,text,readOnly=false) {
  const plan=localIntent(text);
  if(!plan)return null;
  if(readOnly && plan.action==='open')return {text:'本轮只读模式不能打开页面。'};
  const tool={products:'search_products',tasks:'list_tasks',drafts:'list_drafts',knowledge:'search_knowledge',open:'open_page'}[plan.action];
  if(!allowedAgentTool(ctx.chatPreferences,tool))return {text:'已按智能体设置停用这项工作区操作。'};
  switch(plan.action) {
    case 'open': {
      const pages={...standardPages,...ctx.navigation};
      const value=Object.hasOwn(pages,plan.value)?safeAgentRoute(pages[plan.value]):null;
      if (!value || /^(?:admin|platform)(?:\/|$)/.test(value)) return null;
      return {text:'正在打开'+plan.value+'。',navigateTo:value,items:[{title:plan.value,route:value}]};
    }
    case 'products': {
      const result=await findProducts(ctx,plan.value);
      for (const item of result.items ?? []) {
        if (!item.product || thread.products.some(value=>value.id===item.product.id)) continue;
        thread.products.push({...item.product,ref:'商品'+(thread.products.length+1)});
      }
      return {...result,products:thread.products.slice(-20),footer:{title:'在商品列表中查看全部',
        route:'products'}};
    }
    case 'tasks': return recentTasks(ctx,plan.value);
    case 'drafts': return recentDrafts(ctx);
    case 'balance': {
      const wallet=await ctx.api('/v1/credits/wallet');
      return {text:'可用积分 '+wallet.available+'，预占 '+wallet.reserved+'。',items:[{title:'查看积分流水',route:'account'}]};
    }
    case 'knowledge': {
      if(plan.value.length>160)return {text:'检索词最多 160 字。'};
      const {items,conflict}=await ctx.api('/v1/knowledge/search',{method:'POST',body:{query:plan.value,
        ...(thread.knowledgeBaseId?{baseIds:[thread.knowledgeBaseId]}:{})}});
      return {text:conflict?'云端资料中的规则存在冲突，请核对原文或请管理员确认。':items.length===1&&items[0].matchedBy!=='content'?'找到相关文档，请核对原文与对应规格。':items.length===1?'根据《'+items[0].name+'》的原文，'+items[0].snippet.slice(0,450):items.length?'有多份可参考资料，请核对适用商品和规格。':'当前授权范围没有有效依据，请补充商品规格或联系管理员。',
        items:items.slice(0,5).map(row=>({title:row.name,detail:row.snippet,
          route:'resources/'+encodeURIComponent(row.baseId)+'/'+encodeURIComponent(row.documentId)}))};
    }
    default:return null;
  }
}
