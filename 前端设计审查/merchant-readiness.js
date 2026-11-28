import { item, notice } from './live-ui.js';
import { describeError } from './studio-errors.js';

const checks=[
  ['模型登记','/v1/models',r=>r.items.length+' 个可选模型'],
  ['平台业务能力','/v1/shops',r=>r.items.filter(s=>s.capabilities.length).length+' 个启用且有权限的店铺'],
  ['经营与客服店铺','/v1/desk-shops',r=>{
    const commerce = r.items.filter(shop => shop.enabled && shop.commerce).length;
    const customer = r.items.filter(shop => shop.enabled && shop.customer).length;
    return '经营已授权 ' + commerce + ' 家 · 客服已绑定 ' + customer + ' 家';
  }],
  ['网盘绑定','/v1/cloud-assets/status',r=>r.available?'已配置':'未配置'],
  ['飞书绑定','/v1/channels/feishu?limit=1',r=>r.available?'已配置':'未配置'],
  ['视频处理','/v1/video-export/status',r=>r.available?'已启用':'未启用'],
  ['网页检索','/v1/search/web',r=>r.available?'已配置':'未配置'],
  ['微信接入','/v1/channels/wechat/status',r=>r.available?'已配置':'未配置'],
  ['企业微信接入','/v1/channels/wecom/status',r=>r.available?'已配置':'未配置'],
  ['业务短信','/v1/channels/sms/options',r=>r.templates.length+' 个可用模板'],
  ['实时语音','/v1/voice/realtime/options',r=>r.available?'已配置':'未配置'],
];
export function bindReadiness(ctx) {
  ctx.click('readiness',async()=>{
    const target=document.querySelector('[data-readiness-result]');target.textContent='正在读取工作区能力…';
    const results=await Promise.allSettled(checks.map(([,url])=>ctx.api(url)));
    if(!ctx.active())return;
    target.innerHTML=notice('读取时间 '+new Date().toLocaleString('zh-CN'))+results.map((r,i)=>
      item(checks[i][0],r.status==='fulfilled'?checks[i][2](r.value):'读取失败 · '+describeError(r.reason))).join('');
  });
}
