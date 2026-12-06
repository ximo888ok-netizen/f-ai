import { PDD_ORIGIN, PddHttpClient } from '../cs/pdd-http.js';

const RECOMMEND_GOODS_URL = `${PDD_ORIGIN}/latitude/goods/recommendGoods`;
const DETAIL_URL = `${PDD_ORIGIN}/leekmms/activity/query/detail`;
const RULE_V3_URL = `${PDD_ORIGIN}/leekmms/activity/query/enroll/rule_v3`;
const SUGGEST_URL = `${PDD_ORIGIN}/leekmms/activity/query/enroll/rule_suggest_price`;
const ENROLL_V2_URL = `${PDD_ORIGIN}/lakemms/enrollV2`;

const dict = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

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
  const goodsId = Number(rule.goods_id ?? 0);
  const gv = typeof param.enroll_goods_value === 'object' ? Number(param.enroll_goods_value?.goods_value ?? 0) : Number(param.enroll_goods_value ?? 0);
  return gv > 0 && goodsId > 0 ? [{ sku_id: Number(`${goodsId}01`), group_price: gv }] : [];
}

export function buildEnrollBody({ activityId, goodsRules = [], priceControlMap = {}, skuPriceMap = {}, skipQuantity = false }) {
  const skipped = [];
  const goodsVolist = [];
  for (const rule of goodsRules) {
    const goodsId = Number(rule.goods_id ?? 0);
    const skus = extractSkuList(rule);
    if (!skus.length) {
      skipped.push({ goods_id: goodsId, suggest_price: 0, control: 0 });
      continue;
    }
    const goodsControl = Number(priceControlMap[String(goodsId)] ?? priceControlMap[goodsId] ?? 0);
    const createSkuVos = [];
    let rejected = null;
    for (const sku of skus) {
      const skuId = Number(sku.sku_id ?? 0);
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
    if (!createSkuVos.length && rejected) {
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
    body: goodsVolist.length ? { activity_id: Number(activityId), create_goods_vos: goodsVolist } : null,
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
      body: { activity_id: Number(activityId), query_source: 1 },
    });
    if (body?.success !== true) return { success: false, detail: {}, error_msg: String(body?.error_msg ?? '查询活动详情失败') };
    return { success: true, detail: dict(body.result) };
  }

  async function fetchRules(activityId, goodsIds) {
    const payload = { activity_id: Number(activityId), goods_id_list: goodsIds.map(Number) };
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
        skuId: Number(s.sku_id ?? 0),
        spec: String(s.spec_info_str ?? s.spec ?? ''),
        requirePrice: Number(s.require_price ?? 0),
        fillingSkuPrice: calcSuggestPrice(s) || calcFillingPrice(s),
      }));
      return { goodsId: Number(r.goods_id ?? 0), rawRule: r, skus };
    });
  }

  async function preCheck(activityId, goodsIds) {
    const rules = await fetchRules(activityId, goodsIds);
    const found = new Set(rules.map(r => String(r.goodsId)));
    const warnings = [];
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
    const rules = await fetchRules(activityId, goodsIds);
    const built = buildEnrollBody({
      activityId,
      goodsRules: rules.map(r => r.rawRule),
      priceControlMap,
    });
    if (!built.body) {
      return {
        success: false,
        successList: [],
        failList: built.skipped.map(s => ({ goodsId: String(s.goods_id), message: `控价 ${s.control} 分高于平台建议价 ${s.suggest_price} 分` })),
        skipped: built.skipped,
        error: '没有符合建议价约束的商品可提交报名',
      };
    }
    const resp = await client.request('POST', ENROLL_V2_URL, { injectAntiContent: true, noRetry: true, body: built.body });
    const r = dict(resp?.result);
    const okIds = (Array.isArray(r.success_goods_list) ? r.success_goods_list : []).map(x => String(x?.goods_id ?? x)).filter(Boolean);
    const failList = (Array.isArray(r.fail_goods_list) ? r.fail_goods_list : []).map(x => ({
      goodsId: String(x?.goods_id ?? ''),
      message: String(x?.error_msg ?? '报名失败'),
    }));
    if (resp?.success === true && !failList.length && !okIds.length) {
      for (const g of built.body.create_goods_vos) okIds.push(String(g.goods_id));
    }
    return {
      success: okIds.length > 0 || resp?.success === true,
      successList: okIds.map(id => ({ goodsId: id })),
      failList,
      skipped: built.skipped,
      error: resp?.success === true ? '' : String(resp?.error_msg ?? resp?.errorMsg ?? failList[0]?.message ?? '报名提交失败'),
    };
  }

  return { listProducts, getActivityDetail, fetchRules, preCheck, executeEnroll };
}
