import { invokeCsChat, sanitizeModelReply } from '../cs/cs-llm-bridge.js';
import {
  TITLE_LIMITS,
  checkPddSkus,
  checkSellingCopyClaims,
  truncateByPddChars,
  validatePddTitle,
} from './ops-listing-checks.js';

function parseJsonBlock(raw, errMsg) {
  const clean = sanitizeModelReply(String(raw ?? ''));
  const m = clean.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(errMsg);
  return JSON.parse(m[0]);
}

export async function optimizeTitleWithAi(providers, {
  workspaceId, modelId, productName, currentTitle = '', sellingPoints = '', category = '',
}) {
  const system = [
    '你是拼多多搜索流量与爆款标题优化专家。',
    '规则：1) 总长度严格 <= 60 拼多多字符（30个汉字，英文/数字算1字符）；2) 前20字必须同时包含商品主体词、核心属性、适用场景/人群；3) 禁止任何极限词/违禁词/叠词/特殊符号；4) 仅依据提供事实生成，严禁虚构产地、认证或功效。',
    '输出严格 JSON：{"title":"优化后标题","reasons":["优化点1","优化点2","优化点3"]}',
  ].join('\n');
  const user = [
    `核心商品主体：${productName}`,
    category ? `所属类目：${category}` : '',
    currentTitle ? `当前原标题：${currentTitle}` : '',
    sellingPoints ? `真实卖点与规格：${sellingPoints}` : '',
  ].filter(Boolean).join('\n');

  const resp = await invokeCsChat(providers, {
    workspaceId, modelId,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  });
  const parsed = parseJsonBlock(resp.text, 'AI 未返回可解析的标题优化 JSON');
  const rawTitle = String(parsed.title ?? '').trim();
  if (!rawTitle) throw new Error('AI 未产出有效标题');
  const { text: finalTitle, truncated } = truncateByPddChars(rawTitle, TITLE_LIMITS.MAX_CHARS);
  const check = validatePddTitle(finalTitle, productName);
  const reasons = Array.isArray(parsed.reasons) ? parsed.reasons.map(String).filter(Boolean).slice(0, 5) : [];
  return { title: finalTitle, truncated, reasons, ...check, model: resp.modelName };
}

export async function optimizeSkusWithAi(providers, {
  workspaceId, modelId, productName, basePrice = 19.9, splitCount = 4, currentSkus = [], sellingPoints = '',
}) {
  const system = [
    '你是拼多多爆款定价与 SKU 规格矩阵专家。',
    '硬规则：1) 单个规格名 <= 18 字，推荐三段式「规格量 + 档位角色 + 档位卖点」（禁止填产地/保质期/发货仓等共有属性）；2) 最高拼单价不得超过最低拼单价的 2 倍，严禁 ¥1 低价引流；3) 每个 SKU 单买价 singlePrice 必须 >= 拼单价 price + 1 元。',
    '输出严格 JSON：{"specName":"规格","strategy":"定价思路说明","skus":[{"specValue":"如120g 1盒 尝鲜装 破损包赔","price":19.9,"singlePrice":29.9,"quantity":500}]}',
  ].join('\n');
  const user = [
    `商品名称：${productName}`,
    `期望参考基准价：¥${basePrice}，期望拆分档位数：${splitCount}`,
    currentSkus.length ? `现有 SKU：${JSON.stringify(currentSkus)}` : '',
    sellingPoints ? `商品卖点参考：${sellingPoints}` : '',
  ].filter(Boolean).join('\n');

  const resp = await invokeCsChat(providers, {
    workspaceId, modelId,
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
  });
  const parsed = parseJsonBlock(resp.text, 'AI 未返回可解析的 SKU 矩阵 JSON');
  const skus = (Array.isArray(parsed.skus) ? parsed.skus : []).map(s => {
    const price = Number(s.price ?? basePrice);
    const singlePrice = Number(s.singlePrice ?? (price + 2));
    return {
      specValue: String(s.specValue ?? '').trim().slice(0, 30),
      price: Number.isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : Number(basePrice),
      singlePrice: Number.isFinite(singlePrice) && singlePrice > 0 ? Math.round(singlePrice * 100) / 100 : Math.round((price * 1.5) * 100) / 100,
      quantity: Math.max(0, Math.round(Number(s.quantity ?? 200))),
    };
  }).filter(s => s.specValue);
  if (!skus.length) throw new Error('AI 未生成有效 SKU 行');
  const check = checkPddSkus(skus);
  return {
    specName: String(parsed.specName || '规格'),
    strategy: String(parsed.strategy || ''),
    skus,
    ...check,
    model: resp.modelName,
  };
}

export async function extractSellingPointsWithAi(providers, {
  workspaceId, modelId, productName, materialSpecs = '', usageSteps = '', scenarios = '',
}) {
  const system = [
    '你是资深电商营销运营。从商品真实资料中提炼 L1-L4 四维核心短卖点：',
    'L1 使用结果/食欲感官；L2 用料与溢价工艺；L3 做法与省事便利；L4 使用场景与人群搭配。',
    '每条 text 不超过 24 字（优先 8-18 字），严禁空洞大词（如高端、甄选、品质之选），严禁编造资料外营养功效。',
    '输出严格 JSON：{"points":[{"angle":"L1|L2|L3|L4","text":"短卖点","basis":"对应原文事实依据"}],"heroRecommendation":"首图主推文案建议"}',
  ].join('\n');
  const basisText = [productName, materialSpecs, usageSteps, scenarios].filter(Boolean).join('\n');
  const resp = await invokeCsChat(providers, {
    workspaceId, modelId,
    messages: [{ role: 'system', content: system }, { role: 'user', content: basisText }],
  });
  const parsed = parseJsonBlock(resp.text, 'AI 未返回可解析的 L1-L4 卖点 JSON');
  const points = (Array.isArray(parsed.points) ? parsed.points : []).map(p => ({
    angle: String(p.angle || 'L1').slice(0, 8),
    text: String(p.text || '').trim().slice(0, 32),
    basis: String(p.basis || '').trim().slice(0, 200),
  })).filter(p => p.text);
  if (!points.length) throw new Error('AI 未提取出有效商品卖点');
  const warnings = checkSellingCopyClaims(points, basisText);
  return {
    points,
    heroRecommendation: String(parsed.heroRecommendation || points[0]?.text || ''),
    warnings,
    model: resp.modelName,
  };
}
