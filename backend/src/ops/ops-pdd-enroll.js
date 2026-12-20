import { PDD_ORIGIN, PddHttpClient } from '../cs/pdd-http.js';

const RECOMMEND_GOODS_URL = `${PDD_ORIGIN}/latitude/goods/recommendGoods`;
const DETAIL_URL = `${PDD_ORIGIN}/leekmms/activity/query/detail`;
const RULE_V3_URL = `${PDD_ORIGIN}/leekmms/activity/query/enroll/rule_v3`;
const SUGGEST_URL = `${PDD_ORIGIN}/leekmms/activity/query/enroll/rule_suggest_price`;
const ENROLL_V2_URL = `${PDD_ORIGIN}/lakemms/enrollV2`;

const dict = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

// PDD expects numeric identifiers here. Reject aliases and precision loss before encoding JSON.
function numericId(value) {
  const id = Number(value);
  if (!['number', 'string'].includes(typeof value) || !Number.isSafeInteger(id) || id <= 0 || String(id) !== String(value)) {
    throw new Error('活动、商品或规格编号无效，已停止报名');
  }
  return id;
}

function sameGoods(expected, actual) {
  const ids = new Set(expected);
  return ids.size > 0 && ids.size === expected.length && actual.length === ids.size &&
    new Set(actual).size === ids.size && actual.every(id => ids.has(id));
}

export function assertEnrollmentReceipts(goodsIds, result) {
  const { successList, failList } = result;
  if (!Array.isArray(successList) || !Array.isArray(failList) ||
      !sameGoods(goodsIds, [...successList, ...failList].map(x => x.goodsId)) ||
      (result.success === false && successList.length)) {
    throw new Error('报名回执与审批目标不一致，请核对平台记录');
  }
}

function calcSuggestPrice(sku) {
  const keys = ['filling_sku_price', 'require_price', 'min_sale_price', 'current_activity_price', 'multi_percent_suggest_price'];
  let min = 0;
  for (const k of keys) {
    const v = Number(sku[k] ?? 0);
    if (Number.isFinite(v) && v > 0 && (min === 0 || v < min)) min = v;
  }
  return min;
}

function calcFillingPrice(sku) {
  for (const k of ['filling_sku_price', 'require_price', 'current_activity_price', 'sku_activity_price', 'group_price', 'activity_price', 'resource_price', 'price', 'min_price']) {
    const v = Number(sku[k] ?? 0);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return 0;
}

function extractSkuList(rule) {
  const param = dict(rule.enroll_rule_param ?? rule);
  for (const k of ['enroll_goods_big_sale_price', 'enroll_goods_resource_price', 'enroll_goods_spike_price', 'enroll_goods_value', 'enroll_mall_part_select_sku', 'enroll_goods_restrict_activity_price']) {
    const sub = param[k];
    if (sub && typeof sub === 'object' && Array.isArray(sub.sku_info_list) && sub.sku_info_list.length) return sub.sku_info_list;
  }
  // A goods-level quote is not a SKU identifier.
  return [];
}

export function buildEnrollBody({ activityId, goodsRules = [], priceControlMap = {}, skuPriceMap = {}, skipQuantity = false }) {
  const skipped = [];
  const goodsVolist = [];
  for (const rule of goodsRules) {
    const goodsId = numericId(rule.goods_id);
    const skus = extractSkuList(rule);
    if (!skus.length) {
      skipped.push({ goods_id: goodsId, suggest_price: 0, control: 0 });
      continue;
    }
    const goodsControl = Number(priceControlMap[String(goodsId)] ?? priceControlMap[goodsId] ?? 0);
    const createSkuVos = [];
    let rejected = null;
    for (const sku of skus) {
      const skuId = numericId(sku.sku_id);
      let fillingPrice = calcFillingPrice(sku);
      const requirePrice = Number(sku.require_price ?? 0) > 0 ? Number(sku.require_price) : fillingPrice;
      const suggested = calcSuggestPrice(sku);
      const skuCtrl = Number(skuPriceMap[String(skuId)] ?? skuPriceMap[skuId] ?? 0);
      const ctrl = skuCtrl > 0 ? skuCtrl : goodsControl;
      if (ctrl > 0) fillingPrice = ctrl;
      if (suggested > 0 && fillingPrice > suggested) {
        if (ctrl > 0) {
          rejected ??= { goods_id: goodsId, suggest_price: suggested, control: ctrl };
          continue;
        }
        fillingPrice = suggested;
      }
      createSkuVos.push({
        sku_id: skuId,
        sku_activity_price: fillingPrice,
        sku_front_ctx_vo: {
          gear_rule: sku.gear_rule ?? null,
          require_price: requirePrice,
          filling_sku_price: fillingPrice,
          filling_sku_price_gear_rule: sku.filling_sku_price_gear_rule ?? null,
          algorithm_decorate_sku_price: sku.algorithm_decorate_sku_price ?? null,
          tags: sku.tags ?? null,
        },
      });
    }
    if (rejected) {
      skipped.push(rejected);
      continue;
    }
    if (!createSkuVos.length) continue;
    goodsVolist.push({
      goods_id: goodsId,
      create_sku_vos: createSkuVos,
      ...(skipQuantity ? {} : { create_quantity_vo: { activity_stock_type: 1 } }),
    });
  }
  return {
    body: goodsVolist.length ? { activity_id: numericId(activityId), create_goods_vos: goodsVolist } : null,
    skipped,
  };
}

export function createPddEnrollClient({ shopId, userId = '', cookies, fetchImpl = globalThis.fetch }) {
  const client = new PddHttpClient({ shopId, userId, cookies, fetchImpl });

  async function listProducts(page = 1, pageSize = 50) {
    const body = await client.request('POST', RECOMMEND_GOODS_URL, {
      injectAntiContent: true,
      headers: { referer: `${PDD_ORIGIN}/chat-merchant/index.html` },
      body: { uid: '', pageNum: page, pageSize },
    });
    if (body?.success !== true) throw new Error(String(body?.errorMsg ?? '查询商品列表失败'));
    const rawList = Array.isArray(body?.result?.onSaleGoods) ? body.result.onSaleGoods : [];
    return rawList.map(g => ({
      goodsId: String(g.goodsId ?? ''),
      goodsName: String(g.goodsName ?? ''),
      thumbUrl: g.thumbUrl ? String(g.thumbUrl) : '',
      priceMin: Number(g.minOnSaleGroupPrice ?? 0),
      priceMax: Number(g.maxOnSaleGroupPrice ?? 0),
      quantity: Number(g.quantity ?? 0),
      soldQuantity: Number(g.soldQuantity ?? 0),
    })).filter(x => x.goodsId);
  }

  async function getActivityDetail(activityId) {
    const body = await client.request('POST', DETAIL_URL, {
      injectAntiContent: true,
      body: { activity_id: numericId(activityId), query_source: 1 },
    });
    if (body?.success !== true) return { success: false, detail: {}, error_msg: String(body?.error_msg ?? '查询活动详情失败') };
    return { success: true, detail: dict(body.result) };
  }

  async function fetchRules(activityId, goodsIds) {
    const payload = { activity_id: numericId(activityId), goods_id_list: goodsIds.map(numericId) };
    let body = await client.request('POST', RULE_V3_URL, { injectAntiContent: true, body: payload });
    if (body?.success !== true) {
      body = await client.request('POST', SUGGEST_URL, {
        injectAntiContent: true,
        body: { ...payload, source_type: 'PROMO-HomeModule' },
      });
    }
    if (body?.success !== true) throw new Error(String(body?.error_msg ?? body?.errorMsg ?? '获取活动建议价失败'));
    const raw = Array.isArray(body?.result?.enroll_goods_rule_vos) ? body.result.enroll_goods_rule_vos : [];
    return raw.map(r => {
      const skus = extractSkuList(r).map(s => ({
        skuId: numericId(s.sku_id),
        spec: String(s.spec_info_str ?? s.spec ?? ''),
        requirePrice: Number(s.require_price ?? 0),
        fillingSkuPrice: calcSuggestPrice(s) || calcFillingPrice(s),
      }));
      return { goodsId: numericId(r.goods_id), rawRule: r, skus };
    });
  }

  async function preCheck(activityId, goodsIds) {
    const rules = await fetchRules(activityId, goodsIds);
    const found = new Set(rules.map(r => String(r.goodsId)));
    const warnings = sameGoods(goodsIds, rules.map(r => String(r.goodsId))) ? [] : ['平台报价规则与选中商品不一致'];
    for (const gid of goodsIds) {
      if (!found.has(String(gid))) warnings.push(`商品 ${gid} 未返回活动报价规则，可能暂不满足报名条件`);
    }
    return {
      passed: rules.length > 0 && warnings.length === 0,
      canEnrollGoods: rules.map(r => String(r.goodsId)),
      warnings,
      rules,
    };
  }

  async function executeEnroll(activityId, goodsIds, priceControlMap = {}) {
    const blocked = message => ({
      success: false, successList: [], failList: goodsIds.map(goodsId => ({ goodsId, message })), error: message,
    });
    if (Object.keys(priceControlMap).length !== goodsIds.length || goodsIds.some(id =>
      !Object.hasOwn(priceControlMap, id) || !Number.isSafeInteger(priceControlMap[id]) || priceControlMap[id] <= 0)) {
      return blocked('报名控价缺失或无效，未提交');
    }
    const rules = await fetchRules(activityId, goodsIds);
    // Revalidate the final quote, even if an earlier eligibility check passed.
    if (!sameGoods(goodsIds, rules.map(r => String(r.goodsId)))) return blocked('报价商品已变化，未提交');
    const skuIds = rules.flatMap(r => r.skus.map(s => s.skuId));
    if (new Set(skuIds).size !== skuIds.length) return blocked('报价中的规格编号重复，未提交');
    const built = buildEnrollBody({
      activityId,
      goodsRules: rules.map(r => r.rawRule),
      priceControlMap,
    });
    const targets = built.body?.create_goods_vos ?? [];
    if (built.skipped.length || !sameGoods(goodsIds, targets.map(g => String(g.goods_id))) ||
        targets.some(g => !g.create_sku_vos.length || g.create_sku_vos.some(s =>
          s.sku_activity_price !== priceControlMap[g.goods_id] || s.sku_front_ctx_vo.filling_sku_price !== s.sku_activity_price))) {
      return { ...blocked('规格缺失或控价不符合平台要求，整批未提交'), skipped: built.skipped };
    }
    const resp = await client.request('POST', ENROLL_V2_URL, { injectAntiContent: true, noReplay: true, body: built.body });
    const r = dict(resp?.result);
    const okIds = (Array.isArray(r.success_goods_list) ? r.success_goods_list : []).map(x => String(numericId(x?.goods_id ?? x)));
    const failList = (Array.isArray(r.fail_goods_list) ? r.fail_goods_list : []).map(x => ({
      goodsId: String(numericId(x?.goods_id)),
      message: String(x?.error_msg ?? '报名失败'),
    }));
    // A transport-level success is not a per-product enrollment receipt.
    const outcome = {
      success: okIds.length > 0 && resp?.success === true,
      successList: okIds.map(id => ({ goodsId: id })),
      failList,
      skipped: built.skipped,
      error: resp?.success === true ? '' : String(resp?.error_msg ?? resp?.errorMsg ?? failList[0]?.message ?? '报名提交失败'),
    };
    assertEnrollmentReceipts(goodsIds, outcome);
    return outcome;
  }

  return { listProducts, getActivityDetail, fetchRules, preCheck, executeEnroll };
}
