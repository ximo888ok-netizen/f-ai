import { invokeCsChat, sanitizeModelReply } from '../cs/cs-llm-bridge.js';
import { knowledgeMessages } from './ops-knowledge.js';
import { isPlaceholderReview } from './ops-pdd-review.js';

export function cleanReviewReply(raw) {
  let s = sanitizeModelReply(String(raw ?? ''));
  const fence = s.match(/^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/);
  if (fence) s = fence[1].trim();
  s = s.replace(/^(?:回复|答复|reply)\s*[:：]\s*/i, '');
  if (s.length > 1 && /^["'“”‘’「『]/.test(s) && /["'“”‘’」』]$/.test(s)) s = s.slice(1, -1).trim();
  return s.split(/\n+/).map(line => line.trim()).filter(Boolean).join('').slice(0, 400);
}

export async function generateOpsReviewReply(providers, { workspaceId, modelId, review, shopName = '', evidence }) {
  const placeholder = isPlaceholderReview(review.content);
  const lowScore = Number(review.score ?? 5) <= 3;
  const system = lowScore
    ? `你是「${shopName || '本店'}」的售后负责人。针对顾客的中差评，请写出真诚、克制、解决导向的公开商家回复（60-140字）：先致歉共情，针对具体问题说明核查/售后入口（引导联系客服），严禁推卸责任、争辩或擅自承诺未经核实的返现/赔偿。`
    : `你是「${shopName || '本店'}」的店主。针对顾客好评，写出温暖自然、不套路、不超过90字的感谢回复，可结合商品使用体验互动，避免空洞堆砌。`;
  const user = [
    `平台：${review.platform}`,
    `商品：${review.goodsName || '（未标注）'}`,
    `评分：${review.score} 星`,
    `评价内容：${placeholder ? '(顾客仅打分未写文字)' : review.content}`,
  ].join('\n');

  const resp = await invokeCsChat(providers, {
    workspaceId, modelId,
    messages: knowledgeMessages(system,user,evidence),
  });
  const text = cleanReviewReply(resp.text);
  if (!text) throw new Error('AI 未返回可用评价回复文案');
  return { text, model: resp.modelName };
}

export async function analyzeMaliciousReview(providers, { workspaceId, modelId, review }) {
  const system = [
    '你是电商平台评价合规审核专家，负责判断 1-3 星中差评是否符合恶意评价举报条件（严禁对真实物流慢、质量吐槽等正常差评误报）。',
    '举报类型编码：1=广告信息，2=无意义灌水，3=恶意辱骂/敲诈要挟返现，8=疑似同行恶意竞争/虚假差评。',
    '必须返回严格 JSON：{"shouldReport": boolean, "reportType": "1"|"2"|"3"|"8", "confidence": "high"|"medium"|"low", "describes": "若建议举报则给40-120字客观陈述，不建议则说明原因", "reasoning": "判断依据"}',
  ].join('\n');
  const user = [
    `商品：${review.goodsName || '未知商品'}`,
    `评分：${review.score} 星`,
    `订单号：${review.orderSn || '未关联'}`,
    `评价内容：${review.content || '(无文字评价)'}`,
  ].join('\n');

  const resp = await invokeCsChat(providers, {
    workspaceId, modelId,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  });
  const clean = sanitizeModelReply(resp.text);
  const match = clean.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('AI 未返回可解析的举报研判 JSON');
  const obj = JSON.parse(match[0]);
  const describes = String(obj.describes ?? '').trim();
  if (!describes) throw new Error('AI 未给出举报分析说明');
  return {
    shouldReport: obj.shouldReport === true,
    reportType: ['1', '2', '3', '8'].includes(String(obj.reportType)) ? String(obj.reportType) : '8',
    confidence: String(obj.confidence || 'medium'),
    describes: describes.slice(0, 300),
    reasoning: String(obj.reasoning || describes).slice(0, 400),
    model: resp.modelName,
  };
}
