export const TITLE_LIMITS = {
  MAX_CHARS: 60,
  HEAD_PRIORITY_CHARS: 20,
  ROOT_DUP_WARN_RATIO: 0.15,
};

export const SKU_LIMITS = {
  MAX_SPEC_VALUES: 44,
  MAX_SPREAD_RATIO: 1.0,
  SINGLE_BUY_MIN_EXTRA: 1,
  FORBIDDEN_LURE_PRICE: 1,
  MAX_NAME_CHARS: 18,
};

export const FORBIDDEN_TITLE_WORDS = [
  '国家级', '最高级', '最佳', '第一', '唯一', '首个', '首选', '顶级', '极品', '绝版', '万能',
  '100%', '全网最低', '最低价', '史上最低', '根治', '特效', '包治', '零添加保证', '假一赔万',
];

export const SKU_FORBIDDEN_FIELD_WORDS = [
  '产地', '原产地', '发货地', '发货仓', '仓库', '保质期', '有效期', '生产日期', '出厂日期', '厂家', '生产商', '制造商',
];

const DECORATION_RE = /[★☆◆◇■□●○▲△▼▽※→←↑↓【】《》「」『』@#￥%&*+=/\\|~^]/g;

function isWide(ch) {
  const c = ch.codePointAt(0) ?? 0;
  return (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0x33ff) || (c >= 0x3400 && c <= 0x9fff)
    || (c >= 0xa000 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xffe6);
}

export function pddCharLength(text) {
  let n = 0;
  for (const ch of String(text ?? '')) n += isWide(ch) ? 2 : 1;
  return n;
}

export const visualLength = text => Array.from(String(text ?? '')).length;

export function truncateByPddChars(text, maxChars = TITLE_LIMITS.MAX_CHARS) {
  const raw = String(text ?? '').trim();
  if (pddCharLength(raw) <= maxChars) return { text: raw, truncated: false };
  const out = [];
  let used = 0;
  for (const ch of raw) {
    const w = isWide(ch) ? 2 : 1;
    if (used + w > maxChars) break;
    out.push(ch);
    used += w;
  }
  return { text: out.join(''), truncated: true };
}

export function duplicateRootRatio(text) {
  const chars = Array.from(String(text ?? '')).filter(ch => !/\s/.test(ch) && !DECORATION_RE.test(ch));
  if (chars.length < 3) return 0;
  const counts = new Map();
  for (let i = 0; i < chars.length - 1; i += 1) {
    const r = chars[i] + chars[i + 1];
    counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  let dup = 0;
  for (const n of counts.values()) if (n > 1) dup += 1;
  return counts.size ? dup / counts.size : 0;
}

export function findReduplication(text) {
  const chars = Array.from(String(text ?? ''));
  const hits = [];
  for (let i = 0; i < chars.length - 1; i += 1) {
    if (chars[i] === chars[i + 1] && !/\s/.test(chars[i])) hits.push(chars[i] + chars[i + 1]);
  }
  return hits;
}

export function validatePddTitle(title, expectedSubject = '') {
  const clean = String(title ?? '').trim();
  const issues = [];
  const warnings = [];
  const charCount = pddCharLength(clean);
  if (!clean) issues.push('标题不能为空');
  if (charCount > TITLE_LIMITS.MAX_CHARS) issues.push(`标题 ${charCount} 字符，超过 ${TITLE_LIMITS.MAX_CHARS} 字符上限（30汉字）`);
  else if (charCount < TITLE_LIMITS.MAX_CHARS - 8) warnings.push(`标题仅 ${charCount}/${TITLE_LIMITS.MAX_CHARS} 字符，可补充高转化属性或场景词`);

  const black = FORBIDDEN_TITLE_WORDS.filter(w => clean.includes(w));
  if (black.length) issues.push(`命中违禁/极限词：${black.join('、')}`);

  const dup = findReduplication(clean);
  if (dup.length) issues.push(`出现叠词：${dup.join('、')}`);

  const dupRatio = duplicateRootRatio(clean);
  if (dupRatio >= TITLE_LIMITS.ROOT_DUP_WARN_RATIO) warnings.push(`重复词根比例 ${(dupRatio * 100).toFixed(1)}%，建议精简重复词`);

  const symbols = clean.match(DECORATION_RE) ?? [];
  if (symbols.length) issues.push(`含无效装饰符：${[...new Set(symbols)].join(' ')}，建议改用空格`);

  const head = Array.from(clean).slice(0, TITLE_LIMITS.HEAD_PRIORITY_CHARS).join('');
  if (expectedSubject && !head.includes(expectedSubject.trim())) {
    issues.push(`前 ${TITLE_LIMITS.HEAD_PRIORITY_CHARS} 字（「${head}」）未包含核心品名「${expectedSubject}」`);
  }
  return { charCount, hanziCount: visualLength(clean), issues, warnings };
}

export function checkPddSkus(skus = []) {
  const issues = [];
  const warnings = [];
  if (!skus.length) return { issues: ['至少需要 1 个 SKU 规格'], warnings };
  if (skus.length > SKU_LIMITS.MAX_SPEC_VALUES) issues.push(`规格总数 ${skus.length} 超过平台上限 ${SKU_LIMITS.MAX_SPEC_VALUES}`);

  const prices = skus.map(s => Number(s.price)).filter(n => Number.isFinite(n) && n > 0);
  if (prices.length) {
    const minP = Math.min(...prices);
    const maxP = Math.max(...prices);
    if (minP <= SKU_LIMITS.FORBIDDEN_LURE_PRICE) issues.push(`存在 ¥${minP} 低价引流 SKU（不得 <= ¥${SKU_LIMITS.FORBIDDEN_LURE_PRICE}）`);
    if (minP > 0 && (maxP - minP) / minP > SKU_LIMITS.MAX_SPREAD_RATIO) {
      issues.push(`最高拼单价 ¥${maxP} 超过最低价 ¥${minP} 的 2 倍，易被平台判 SKU 价差作弊`);
    }
  }
  for (const s of skus) {
    const p = Number(s.price);
    const sp = Number(s.singlePrice);
    if (!Number.isFinite(sp) || sp < p + SKU_LIMITS.SINGLE_BUY_MIN_EXTRA) {
      issues.push(`规格「${s.specValue}」单买价 ¥${sp || 0} 需 >= 拼单价 + ¥${SKU_LIMITS.SINGLE_BUY_MIN_EXTRA}`);
    }
    if (visualLength(s.specValue) > SKU_LIMITS.MAX_NAME_CHARS) {
      issues.push(`规格名「${s.specValue}」超过 ${SKU_LIMITS.MAX_NAME_CHARS} 字符上限`);
    }
    const fieldHits = SKU_FORBIDDEN_FIELD_WORDS.filter(w => String(s.specValue).includes(w));
    if (fieldHits.length) warnings.push(`规格「${s.specValue}」含共有属性词（${fieldHits.join('、')}），建议改为档位区分信息`);
    if (!/\d/.test(String(s.specValue))) warnings.push(`规格「${s.specValue}」缺少规格数字/计量单位，不利于搜索匹配`);
  }
  return { issues, warnings };
}

const NUTRITION_RE = /(?:低|无|零|0|高|富含)(?:脂|蔗糖|糖|钠|盐|卡|热量|能量|蛋白|膳食纤维|纤维|钙)|更健康|最健康/g;

export function checkSellingCopyClaims(points = [], basisText = '') {
  const warnings = [];
  const compactBasis = String(basisText ?? '').replace(/\s+/g, '');
  for (const p of points) {
    const hits = String(p.text ?? '').replace(/\s+/g, '').match(NUTRITION_RE) ?? [];
    for (const h of hits) {
      if (!compactBasis.includes(h)) warnings.push(`卖点「${p.text}」中的宣称「${h}」在原料资料中缺少明确依据`);
    }
    if (/^\d+(?:\.\d+)?\s*(?:g|kg|ml|克|毫升)$/i.test(String(p.text ?? '').trim())) {
      warnings.push(`卖点「${p.text}」仅罗列参数，缺乏买家可感知的购买理由`);
    }
  }
  return warnings;
}
