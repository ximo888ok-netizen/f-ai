const FXG_ORIGIN = 'https://fxg.jinritemai.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

export async function fetchDouyinReviews(cookieHeader, {
  page = 0, pageSize = 20, rank = 0, replySearch = 0, fetchImpl = globalThis.fetch,
} = {}) {
  const url = new URL('/product/tcomment/commentList', FXG_ORIGIN);
  url.search = new URLSearchParams({
    status_filter: '0', content_search: '0', reply_search: String(replySearch), appeal_search: '0',
    bad_comment_class_tag_key: '', rank: String(rank), count_ecology_score_filter: '0',
    random: String(Math.random()), page: String(page), pageSize: String(pageSize),
    appid: '1', _bid: 'ffa_aftersale', aid: '4272',
  }).toString();
  const res = await fetchImpl(url.href, {
    headers: { cookie: cookieHeader, accept: 'application/json', referer: `${FXG_ORIGIN}/ffa/maftersale/comment`, 'user-agent': UA },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`抖店评价列表请求失败（HTTP ${res.status}）`);
  const json = await res.json();
  const code = Number(json.st ?? json.code ?? -1);
  if (code !== 0) throw new Error(`抖店评价列表异常：${String(json.msg ?? code)}`);
  const list = Array.isArray(json.data) ? json.data : [];
  return {
    total: Number(json.total ?? list.length),
    items: list.map(row => ({
      reviewId: String(row.id ?? ''),
      goodsId: String(row.product_id ?? ''),
      goodsName: String(row.product_name ?? row.sku ?? ''),
      orderSn: String(row.order_id ?? ''),
      score: Number(row.rank ?? 5),
      content: typeof row.content === 'string' ? row.content : '',
      images: [
        ...(Array.isArray(row.photos) ? row.photos : []),
        ...(Array.isArray(row.videos) ? row.videos : []),
      ].map(x => (typeof x === 'string' ? x : x?.url || '')).filter(Boolean),
      reviewTime: String(row.comment_time ?? ''),
      isReported: false,
      replyText: typeof row.shop_reply === 'string' ? row.shop_reply : '',
      replyStatus: row.is_shop_reply === true ? 1 : 0,
    })).filter(r => r.reviewId),
  };
}

export async function submitDouyinReviewReply(cookieHeader, {
  commentIds, reply, token = '', fetchImpl = globalThis.fetch,
}) {
  const ids = (Array.isArray(commentIds) ? commentIds : [commentIds]).map(String).filter(Boolean);
  if (!ids.length) throw new Error('评价 ID 不能为空');
  const clean = String(reply ?? '').trim().slice(0, 500);
  if (!clean) throw new Error('回复内容不能为空');
  const url = new URL('/product/tcomment/shopBatchReply', FXG_ORIGIN);
  url.search = new URLSearchParams({ appid: '1', _bid: 'ffa_aftersale', aid: '4272' }).toString();
  const res = await fetchImpl(url.href, {
    method: 'POST',
    headers: {
      cookie: cookieHeader, 'content-type': 'application/json', accept: 'application/json',
      referer: `${FXG_ORIGIN}/ffa/maftersale/comment`, origin: FXG_ORIGIN, 'user-agent': UA,
    },
    body: JSON.stringify({
      id_list: ids, reply: clean, appid: 1, __token: token, _bid: 'ffa_aftersale',
      aid: 4272, aftersale_platform_source: 'fxg', _lid: String(Date.now()),
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`抖店评价回复提交失败（HTTP ${res.status}）`);
  const json = await res.json();
  if (Number(json.errno ?? -1) !== 0 || Number(json.st ?? -1) !== 0) {
    throw new Error(`抖店评价回复被拒绝：${String(json.msg ?? json.errno ?? '未知错误')}`);
  }
  return { ok: true };
}
