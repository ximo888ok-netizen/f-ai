import { generateAntiContent } from '../cs/pdd-anti-content.js';
import { invokeCsChat, sanitizeModelReply } from '../cs/cs-llm-bridge.js';

export const PDD_AD_ORIGIN = 'https://yingxiao.pinduoduo.com';
export const AD_OK_CODE = 1000;
const AD_SCENES_MODE = 1;
const AD_REPORT_PROMOTION_TYPE = 9;
const AD_REPORT_BLOCK_TYPES = [1];

export const AD_PLATFORM_LIMITS = [
  { item: '修改日预算', rule: '每日 5 次', field: 'availableBudgetChangeNumberToday = 5' },
  { item: '切换计划策略', rule: '每日 3 次', field: 'maxSwitchPlanStrategyTimes = 3' },
  { item: '调整 ROI 出价', rule: '7 天 1 次', field: 'limitNextChangeTime − limitLastChangeTime = 7 天' },
  { item: '启停计划', rule: '服务端节流', field: 'failedList 返回「操作频繁，请稍后再试」' },
];

export const AD_URLS = {
  advertiserInfo: `${PDD_AD_ORIGIN}/mms-gateway/venus/api/user/info`,
  accountAll: `${PDD_AD_ORIGIN}/mms-gateway/reinhardt/homepage/v3/accountAll`,
  promotionList: `${PDD_AD_ORIGIN}/mms-gateway/venus/api/goods/promotion/v3/list`,
  hourlyReport: `${PDD_AD_ORIGIN}/mms-gateway/poseidon/api/report/queryHourlyRangeReport`,
  updateMaxCost: `${PDD_AD_ORIGIN}/mms-gateway/venus/api/goods/promotion/update/max/cost`,
  batchUpdateBid: `${PDD_AD_ORIGIN}/mms-gateway/venus/api/promotion/batchUpdateBid`,
  batchUpdateStatus: `${PDD_AD_ORIGIN}/mms-gateway/venus/api/global/unit/batchUpdateStatus`,
  batchCreate: `${PDD_AD_ORIGIN}/mms-gateway/venus/api/promotion/batchCreate`,
};

export const AD_REFERER = {
  overview: `${PDD_AD_ORIGIN}/mains/promotionOverview`,
  promotionList: `${PDD_AD_ORIGIN}/goods/promotion/list`,
};

const dict = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const str = v => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));

export function readUnit(v) {
  const d = dict(v);
  if (!d) return null;
  const n = Number(d.value);
  if (!Number.isFinite(n)) return null;
  return { unit: typeof d.unit === 'string' ? d.unit : '', value: n, unitCode: Number(d.unitCode ?? 0) };
}

export const yuanOf = v => { const u = readUnit(v); return u && (u.unit === 'YUAN' || u.unit === '') ? u.value : null; };
export const percentOf = v => { const u = readUnit(v); return u && u.unit === 'PERCENT' ? u.value : null; };
export const ratioOf = v => { const u = readUnit(v); return u && (u.unit === 'PER_ONE' || u.unit === '') ? u.value : null; };
export const countOf = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export function toReportMetrics(raw) {
  const d = dict(raw);
  if (!d) return { impression: null, click: null, ctr: null, cvr: null, spendYuan: null, gmvYuan: null, orderNum: null, roi: null, costPerOrderYuan: null };
  return {
    impression: countOf(d.impression),
    click: countOf(d.click),
    ctr: percentOf(d.ctr),
    cvr: percentOf(d.cvr),
    spendYuan: yuanOf(d.orderSpend) ?? yuanOf(d.spend),
    gmvYuan: yuanOf(d.netGmv) ?? yuanOf(d.gmv) ?? yuanOf(d.payGmv),
    orderNum: countOf(d.netOrderNum) ?? countOf(d.orderNum),
    roi: ratioOf(d.orderSpendNetRoi) ?? ratioOf(d.settlementRoi),
    costPerOrderYuan: yuanOf(d.costPerOrder) ?? yuanOf(d.orderSpendNetCostPerOrder),
  };
}

export function toPromotion(raw) {
  const d = dict(raw);
  if (!d) return null;
  const adId = str(d.adId);
  if (!adId) return null;
  const goods = dict(d.goodsInfo) ?? {};
  const status = countOf(d.dataOperateStatus);
  return {
    adId,
    planId: str(d.planId),
    goodsId: str(d.goodsId) || str(goods.goodsId),
    adName: str(d.adName),
    operateStatus: status,
    operateStatusText: status === 1 ? '推广中' : status === 2 ? '暂停' : status === null ? '未知' : `状态 ${status}`,
    running: status === 1,
    maxCostYuan: yuanOf(d.maxCost),
    dailyCostYuan: yuanOf(d.dailyCost),
    targetRoi: ratioOf(d.targetRoi),
    remainBudgetPercent: percentOf(d.remainMaxCostRatio),
    goodsName: str(goods.goodsName),
    goodsThumb: str(goods.thumbUrl) || str(goods.goodsThumbUrl),
    budgetChangeLeftToday: countOf(d.availableBudgetChangeNumberToday),
    report: toReportMetrics(d.reportInfo),
  };
}

export const toPromotionList = raw => (Array.isArray(raw) ? raw.map(toPromotion).filter(Boolean) : []);

export function toAccountOverview(raw) {
  const d = dict(raw);
  if (!d) return { totalBalanceYuan: null, spendableYuan: null, lockedYuan: null };
  const spendable = yuanOf(d.spendableBalanceWithUnit);
  return {
    totalBalanceYuan: yuanOf(d.totalBalanceWithUnit) ?? spendable,
    spendableYuan: spendable,
    lockedYuan: yuanOf(d.lockedWithUnit) ?? yuanOf(d.lockedBalanceWithUnit),
  };
}

export function isValidPddTarget(id) {
  if (typeof id === 'number') return Number.isSafeInteger(id) && id > 0;
  if (typeof id !== 'string' || !id || id.trim() !== id) return false;
  const n = Number(id);
  // Opaque identifiers are preserved verbatim. Numeric ones must round-trip exactly.
  return Number.isNaN(n) || (Number.isSafeInteger(n) && n > 0 && String(n) === id);
}

function wireId(id) {
  if (!isValidPddTarget(id)) throw new Error('广告目标编号无效或无法精确传输');
  return Number.isNaN(Number(id)) ? id : Number(id);
}

export const isExactAdValue = n => Number.isFinite(n) && n > 0 && Number(n.toFixed(2)) === n;

export function toWriteOutcome(raw, target = 'adId') {
  const d = dict(raw);
  const unrecognized = { ok: [], failed: [], recognized: false };
  if (!d || (!Array.isArray(d.successList) && !Array.isArray(d.failedList)) ||
      [d.successList, d.failedList].some(list => list != null && !Array.isArray(list))) return unrecognized;
  const idOf = item => isValidPddTarget(item?.[target]) ? String(item[target]) : '';
  const ok = (d.successList ?? []).map(idOf);
  const failed = (Array.isArray(d.failedList) ? d.failedList : []).map(item => ({
    id: idOf(item),
    message: str(dict(item)?.errorMessage) || str(dict(item)?.errorMsg) || '平台拒绝该项操作',
  }));
  const ids = [...ok, ...failed.map(x => x.id)];
  if (!ids.length || ids.includes('') || new Set(ids).size !== ids.length ||
      (d.success === false && ok.length)) return unrecognized;
  return { ok, failed, recognized: true };
}

function readSingleWriteError(raw) {
  const d = dict(raw);
  if (!d) return '';
  if (typeof d.errorInfo === 'string' && d.errorInfo.trim()) return d.errorInfo.trim();
  const events = Array.isArray(d.adOperateTriggerEventList) ? d.adOperateTriggerEventList : [];
  for (const e of events) {
    const msg = str(dict(e)?.errorMessage) || str(dict(e)?.msg);
    if (msg) return msg;
  }
  return '';
}

export function createPddAdClient({ cookieHeader, fetchImpl = globalThis.fetch }) {
  async function post(url, payload, referer) {
    const ac = generateAntiContent();
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        cookie: cookieHeader, referer, origin: PDD_AD_ORIGIN,
        'content-type': 'application/json', 'anti-content': ac,
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/134.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({ crawlerInfo: ac, ...payload }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`营销网关 HTTP ${res.status}`);
    const body = await res.json();
    if (body?.success !== true || Number(body?.errorCode) !== AD_OK_CODE) {
      const msg = str(body?.errorMsg || body?.error_msg) || `营销网关失败（errorCode=${String(body?.errorCode)}）`;
      const err = new Error(msg);
      if (Number(body?.mikasaErrorCode) === 10 || /登录态/.test(msg)) err.code = 'AD_AUTH_EXPIRED';
      throw err;
    }
    return dict(body.result) ?? {};
  }

  const positive = (name, val) => {
    const n = Number(val);
    if (!isExactAdValue(n)) throw new Error(`${name} 必须为正数且最多保留两位小数`);
    return n;
  };
  const unitVal = v => ({ value: Number(v).toFixed(2), unitCode: 1 });

  async function getAdvertiserInfo() {
    const r = await post(AD_URLS.advertiserInfo, {}, AD_REFERER.overview);
    const mall = dict(r.mall) ?? {};
    return { mallId: str(mall.mallId || r.mallId), advertiserName: str(mall.mallName || r.advertiserName), advertiserStatus: countOf(r.advertiserStatus) };
  }

  async function getAccountOverview() {
    return toAccountOverview(await post(AD_URLS.accountAll, {}, AD_REFERER.overview));
  }

  async function listPromotions({ beginDate, endDate, pageNumber = 1, pageSize = 50 }) {
    const r = await post(AD_URLS.promotionList, {
      clientType: 1, blockType: 3, scenesMode: AD_SCENES_MODE, withTagsInfo: true,
      beginDate, endDate, pageNumber, pageSize, sortBy: 9999,
    }, AD_REFERER.promotionList);
    return { promotions: toPromotionList(r.adInfos), totalAdNum: countOf(r.totalAdNum) ?? 0, summary: toReportMetrics(r.sumReportInfo) };
  }

  async function getHourlyReport({ entityId, startDate, endDate, endDayHour }) {
    const dayStart = s => `${String(s).slice(0, 10)} 00:00:00`;
    const r = await post(AD_URLS.hourlyReport, {
      clientType: 1, entityId: wireId(entityId), queryDimensionType: 0,
      startDate: dayStart(startDate), endDate: dayStart(endDate), endDayHour: endDayHour ?? new Date().getHours(),
      reportPromotionType: AD_REPORT_PROMOTION_TYPE, blockTypes: AD_REPORT_BLOCK_TYPES, returnLastUpdateTime: true,
    }, AD_REFERER.overview);
    const toRows = arr => (Array.isArray(arr) ? arr.map(dict).filter(x => x && str(x.date)).map(x => ({ date: str(x.date), metrics: toReportMetrics(x) })) : []);
    return { hourly: toRows(r.hourlyReportList), daily: toRows(r.dailyReportList), summary: toReportMetrics(r.sumReport) };
  }

  async function updateMaxCost(adId, maxCostYuan) {
    const r = await post(AD_URLS.updateMaxCost, {
      adId: wireId(adId), invitationSource: 110461, maxCost: unitVal(positive('日预算', maxCostYuan)),
    }, AD_REFERER.promotionList);
    const err = readSingleWriteError(r);
    if (!isValidPddTarget(r.adId) || String(r.adId) !== String(adId) ||
        (!err && (r.success !== true || r.errorInfo || r.failedList?.length))) {
      return {success:false,ok:[],failed:[],error:'预算变更回执不完整，请核对平台记录'};
    }
    return err ? { success: false, ok: [], failed: [{ id: String(adId), message: err }], error: err } : { success: true, ok: [String(adId)], failed: [], error: null };
  }

  const finishWrite = (r, target) => {
    const o = toWriteOutcome(r, target);
    if (!o.recognized) return { success: false, ok: [], failed: [], error: '平台返回了未识别的结果格式，操作结果未知' };
    return { success: o.ok.length > 0, ok: o.ok, failed: o.failed, error: o.failed[0]?.message ?? null };
  };

  async function batchUpdateBid(items) {
    const updateBidList = items.map(it => ({
      adId: wireId(it.adId), targetRoi: unitVal(positive('目标ROI', it.targetRoi)), isAdvertiserEnableAdvanced: false,
    }));
    return finishWrite(await post(AD_URLS.batchUpdateBid, { updateBidList }, AD_REFERER.promotionList));
  }

  async function batchUpdateStatus(adIdList, running) {
    return finishWrite(await post(AD_URLS.batchUpdateStatus, {
      dataOperateStatus: running ? 1 : 2, adIdList: adIdList.map(wireId),
    }, AD_REFERER.promotionList));
  }

  async function batchCreate({ goodsId, maxCostYuan, targetRoi }) {
    return finishWrite(await post(AD_URLS.batchCreate, {
      adInfoList: [{ goodsId: wireId(goodsId), maxCost: unitVal(positive('日预算', maxCostYuan)), bidType: 1, targetRoi: unitVal(positive('目标ROI', targetRoi)) }],
      invitationSource: 110031,
    }, AD_REFERER.promotionList), 'goodsId');
  }

  return { getAdvertiserInfo, getAccountOverview, listPromotions, getHourlyReport, updateMaxCost, batchUpdateBid, batchUpdateStatus, batchCreate };
}

export async function diagnoseAdsWithAi(providers, { workspaceId, modelId, overview, promotions, summary }) {
  const system = [
    '你是拼多多直通车/全站推广资深投手顾问。严格依据真实账户余额、计划花费、净成交GMV、实际ROI与目标ROI作诊断，严禁编造数据。',
    '输出严格 JSON：{"headline":"一句话核心结论","healthScore":0-100,"actions":[{"adId":"计划ID","goodsName":"商品名","action":"建议动作如提高预算/下调ROI/暂停观察","reason":"依据指标","priority":"high"|"medium"|"low"}],"riskWarnings":["风险提示"]}',
  ].join('\n');
  const snapshot = {
    overview, summary,
    promotions: promotions.slice(0, 20).map(p => ({
      adId: p.adId, adName: p.adName, goodsName: p.goodsName, running: p.running,
      maxCostYuan: p.maxCostYuan, targetRoi: p.targetRoi, report: p.report,
    })),
  };
  const resp = await invokeCsChat(providers, {
    workspaceId, modelId,
    messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(snapshot) }],
  });
  const m = sanitizeModelReply(resp.text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI 未返回可解析的投流诊断 JSON');
  const parsed = JSON.parse(m[0]);
  return {
    headline: String(parsed.headline || '已完成推广账户诊断'),
    healthScore: Math.min(100, Math.max(0, Number(parsed.healthScore ?? 75))),
    actions: Array.isArray(parsed.actions) ? parsed.actions.slice(0, 12) : [],
    riskWarnings: Array.isArray(parsed.riskWarnings) ? parsed.riskWarnings.slice(0, 6) : [],
    model: resp.modelName,
  };
}
