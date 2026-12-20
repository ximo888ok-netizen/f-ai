import { pddWriteConfirmed } from '../cs/pdd-cs-api.js';
const SATURN_BASE = 'https://mms.pinduoduo.com/saturn';
const SATURN_REFERER = { referer: 'https://mms.pinduoduo.com/' };
const USER_TYPE_SELLER = 1;

const PLACEHOLDER_PATTERNS = [
  /^该用户觉得商品很好/,
  /^该用户觉得商品不错/,
  /^该用户未填写评价/,
  /^此用户没有填写评价/,
  /^用户未评价/,
  /^系统默认(?:好评|评价)/,
];

export const isPlaceholderReview = content => {
  const s = String(content ?? '').trim();
  return !s || PLACEHOLDER_PATTERNS.some(re => re.test(s));
};

const dict = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const pick = (obj, ...keys) => {
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  return undefined;
};

export function normalizePddReview(raw) {
  const row = dict(raw);
  const rr = dict(pick(row, 'reportResult', 'report_result'));
  const isReported = Object.keys(rr).length > 0 && Number(rr.status ?? 0) !== 99;
  const replyRaw = pick(row, 'reply', 'replyContent', 'reply_content');
  const imagesRaw = pick(row, 'imageUrls', 'image_urls', 'images', 'picUrls', 'pictures');
  return {
    reviewId: String(pick(row, 'reviewId', 'review_id', 'id') ?? ''),
    goodsId: String(pick(row, 'goodsId', 'goods_id') ?? ''),
    goodsName: String(pick(row, 'goodsName', 'goods_name') ?? ''),
    orderSn: String(pick(row, 'orderSn', 'order_sn') ?? ''),
    score: Number(pick(row, 'descScore', 'score', 'star') ?? 0),
    content: String(pick(row, 'comment', 'content', 'desc') ?? ''),
    images: Array.isArray(imagesRaw) ? imagesRaw.filter(x => typeof x === 'string') : [],
    reviewTime: String(pick(row, 'createTime', 'createdAt', 'created_at', 'createdAtStr') ?? ''),
    isReported,
    replyText: replyRaw ? String(replyRaw) : '',
    replyStatus: Number(pick(row, 'replyStatus', 'reply_status') ?? 0),
  };
}

export class PddSaturnApi {
  constructor(client) {
    this.client = client;
  }

  post(url, body, extra = {}) {
    return this.client.request('POST', url, { body, headers: SATURN_REFERER, injectAntiContent: true, ...extra });
  }

  async getReviewsList({ pageNo = 1, pageSize = 20, descScore = null, orderSn = '', startTime = null, endTime = null } = {}) {
    const payload = { startTime, endTime, pageNo, pageSize, orderSn };
    if (Array.isArray(descScore) && descScore.length) payload.descScore = descScore.map(String);
    const body = await this.post(`${SATURN_BASE}/reviews/list`, payload);
    if (body?.success !== true) {
      throw new Error(String(pick(dict(body), 'errorMsg', 'error_msg') ?? '拼多多评价列表查询失败'));
    }
    const result = dict(body.result);
    const rawList = pick(result, 'data', 'list', 'reviews', 'review_list');
    const items = Array.isArray(rawList) ? rawList.map(normalizePddReview).filter(r => r.reviewId) : [];
    const total = Number(pick(result, 'totalNum', 'total', 'totalCount', 'total_count') ?? items.length);
    return { items, total };
  }

  async getReviewsTypeAgg(rangeType = 4) {
    const body = await this.post(`${SATURN_BASE}/reviews/type/agg`, { rangeType });
    const r = dict(body?.result ?? body);
    const good = Number(pick(r, 'good', 'goodCount', 'good_count') ?? 0);
    const middle = Number(pick(r, 'middle', 'middleCount', 'middle_count') ?? 0);
    const bad = Number(pick(r, 'bad', 'badCount', 'bad_count') ?? 0);
    const total = Number(pick(r, 'total', 'totalCount', 'total_count') ?? (good + middle + bad));
    return { good, middle, bad, total, goodRate: Number(pick(r, 'goodRate', 'good_rate') ?? (total > 0 ? good / total : 0)) };
  }

  async getReviewReplies(reviewId, goodsId) {
    const payload = { reviewId, size: 10, page: 1, filterType: 0 };
    if (Number(goodsId) > 0) payload.goodsId = Number(goodsId);
    const body = await this.post(`${SATURN_BASE}/review/reply/list`, payload);
    if (body?.success !== true) return { verified: false, hasSellerReply: false, count: 0 };
    const list = Array.isArray(body.result?.replyList) ? body.result.replyList : [];
    const hasSellerReply = list.some(r => Number(r?.userInfo?.userType ?? 0) === USER_TYPE_SELLER);
    return { verified: true, hasSellerReply, count: list.length };
  }

  async submitReviewReply({ reviewId, content, goodsId }) {
    const clean = String(content ?? '').trim().slice(0, 500);
    if (!clean) throw new Error('回复内容不能为空');
    const payload = { content: clean, reviewId, userType: USER_TYPE_SELLER, insistSend: false };
    if (goodsId) payload.goodsId = goodsId;
    const body = await this.post(`${SATURN_BASE}/review/reply/submit`, payload, { noReplay: true });
    if (!pddWriteConfirmed(body)) {
      throw new Error(String(pick(dict(body), 'errorMsg', 'error_msg') ?? '拼多多评价回复提交失败'));
    }
    return { ok: true, errorCode: body.errorCode ?? null };
  }

  async reportReview({ reviewId, reportType = '8', describes = '', pictureUrls = [] }) {
    const body = await this.post(
      `${SATURN_BASE}/reportedReview/edit/createReportedReview`,
      { reviewId, reportType: String(reportType), pictureUrls, describes: String(describes).slice(0, 500) },
      { noReplay: true },
    );
    if (!pddWriteConfirmed(body)) {
      throw new Error(String(pick(dict(body), 'errorMsg', 'error_msg') ?? '拼多多恶意评价举报提交失败'));
    }
    return { ok: true };
  }
}
