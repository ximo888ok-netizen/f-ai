export const PDD_MSG_TYPE = {
  TEXT: 0,
  IMAGE: 1,
  EMOTION: 5,
  VIDEO: 14,
  TRANSFER: 24,
  GOODS_SPEC: 64,
  WITHDRAW: 1002,
};

export const PDD_SUB_TYPE = {
  GOODS_INQUIRY: 0,
  ORDER_INFO: 1,
};

const PLATFORM_SYSTEM_KEYWORDS = [
  '机器人已暂停接待', '点此【立即恢复接待】', '立即恢复接待',
  '此问题机器人不重复回答', '消费者多次触发相同答案', '为避免插嘴、抢答',
  '已为您转接人工', '正在为您转接人工', '已为您接通人工',
  '机器人已为您转接', '消费者已退出会话', '消费者已离开',
];

const URL_KEYS = ['url', 'img_url', 'image_url', 'video_url', 'origin_url', 'thumb_url', 'pic_url'];

export function isPlatformSystemNotice(text) {
  return typeof text === 'string' && PLATFORM_SYSTEM_KEYWORDS.some(kw => text.includes(kw));
}

export function extractMediaUrl(content, info, depth = 0) {
  const fromObj = (val, d) => {
    if (d > 3 || val === null || val === undefined) return '';
    if (typeof val === 'string') return /^https?:\/\//i.test(val.trim()) ? val.trim() : '';
    if (Array.isArray(val)) {
      for (const item of val) { const hit = fromObj(item, d + 1); if (hit) return hit; }
      return '';
    }
    if (typeof val === 'object') {
      for (const k of URL_KEYS) {
        if (typeof val[k] === 'string' && /^https?:\/\//i.test(val[k].trim())) return val[k].trim();
      }
      for (const v of Object.values(val)) { const hit = fromObj(v, d + 1); if (hit) return hit; }
    }
    return '';
  };
  const infoHit = fromObj(info, depth);
  if (infoHit) return infoHit;
  const trimmed = String(content ?? '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed.split(/\s+/)[0];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { return fromObj(JSON.parse(trimmed), 0); } catch { return ''; }
  }
  return '';
}

function extractGoodsIdFromLink(text) {
  const m = /[?&]goods_id=(\d+)/i.exec(text ?? '');
  return m ? m[1] : '';
}

function pickStr(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

function formatStructured(kind, info, rawContent) {
  const src = info && typeof info === 'object' ? info : {};
  const nested = src.data && typeof src.data === 'object' ? src.data : {};
  const text = String(rawContent ?? '').trim();
  const payload = {};
  const put = (k, v) => { if (v) payload[k] = v; };

  if (kind === 'goods_spec') {
    put('goods_id', pickStr(nested, ['goodsID', 'goods_id', 'goodsId']) || extractGoodsIdFromLink(text));
    put('goods_name', pickStr(nested, ['goodsName', 'goods_name']));
    put('goods_price', pickStr(nested, ['goodsPrice', 'goods_price']));
    put('goods_spec', pickStr(nested, ['spec', 'goodsSpec', 'goods_spec']));
  } else if (kind === 'order_info') {
    put('order_id', pickStr(src, ['orderSequenceNo', 'order_id', 'orderSn', 'order_sn']));
    put('goods_id', pickStr(src, ['goodsID', 'goods_id', 'goodsId']));
    put('goods_name', pickStr(src, ['goodsName', 'goods_name']));
    put('goods_spec', pickStr(src, ['spec', 'goods_spec']));
    put('order_status', pickStr(src, ['afterSalesStatus', 'orderStatus', 'order_status']));
  } else {
    put('goods_id', pickStr(src, ['goodsID', 'goods_id', 'goodsId']) || extractGoodsIdFromLink(text));
    put('goods_name', pickStr(src, ['goodsName', 'goods_name']));
    put('goods_price', pickStr(src, ['goodsPrice', 'goods_price']));
    if (/^https?:\/\//i.test(text)) put('link_url', text);
  }

  if (!Object.keys(payload).length) return { content: text || `[${kind}]`, payload: undefined };
  const parts = [];
  if (payload.goods_name) parts.push(`商品:${payload.goods_name}`);
  if (payload.goods_id) parts.push(`ID:${payload.goods_id}`);
  if (payload.goods_spec) parts.push(`规格:${payload.goods_spec}`);
  if (payload.goods_price) parts.push(`价格:${payload.goods_price}`);
  if (payload.order_id) parts.push(`订单:${payload.order_id}`);
  if (payload.order_status) parts.push(`状态:${payload.order_status}`);
  return { content: parts.join(' | ') || JSON.stringify(payload), payload };
}

function toTimestamp(rawTime) {
  if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
    const ms = rawTime > 1e12 ? rawTime : rawTime * 1000;
    return Number.isNaN(new Date(ms).getTime()) ? Date.now() : ms;
  }
  if (typeof rawTime === 'string' && rawTime) {
    const n = Number(rawTime);
    if (!Number.isNaN(n)) return toTimestamp(n);
    const parsed = Date.parse(rawTime);
    return Number.isNaN(parsed) ? Date.now() : parsed;
  }
  return Date.now();
}

export function unwrapPddFrames(raw) {
  if (!raw || typeof raw !== 'object') return [raw];
  if (Array.isArray(raw.push_data?.data)) return raw.push_data.data;
  if (Array.isArray(raw.data) && raw.data.some(x => x && typeof x === 'object' && 'message' in x)) return raw.data;
  return [raw];
}

export function parsePddFrame(raw) {
  if (!raw || typeof raw !== 'object') return { status: 'ignored', reason: 'not-object' };
  if (raw.response === 'auth') return { status: 'ignored', reason: 'auth-frame' };
  const msg = raw.message;
  if (!msg || typeof msg !== 'object') return { status: 'ignored', reason: 'no-message' };

  const fromRole = String(msg.from?.role ?? '');
  const toRole = String(msg.to?.role ?? '');
  const fromUid = msg.from?.uid !== undefined && msg.from?.uid !== null ? String(msg.from.uid) : '';
  const toUid = msg.to?.uid !== undefined && msg.to?.uid !== null ? String(msg.to.uid) : '';
  const rawContent = typeof msg.content === 'string' ? msg.content : '';
  const info = msg.info && typeof msg.info === 'object' ? msg.info : undefined;
  const type = Number(msg.type ?? -1);
  const subType = Number(msg.sub_type ?? -1);

  let kind = 'unknown';
  let content = rawContent;
  let payload;
  let mediaUrl = '';

  if (fromRole === 'mall_cs') {
    kind = 'mall_cs';
    if (type === PDD_MSG_TYPE.TRANSFER) {
      payload = { transfer: true, origin_id: info?.origin_id, target_id: info?.target_id };
    }
  } else if (type === PDD_MSG_TYPE.IMAGE) {
    kind = 'image';
    mediaUrl = extractMediaUrl(rawContent, info);
    content = mediaUrl ? '[图片消息]' : (rawContent || '[图片消息]');
  } else if (type === PDD_MSG_TYPE.VIDEO) {
    kind = 'video';
    mediaUrl = extractMediaUrl(rawContent, info);
    content = mediaUrl ? '[视频消息]' : (rawContent || '[视频消息]');
  } else if (type === PDD_MSG_TYPE.EMOTION) {
    kind = 'emotion';
    content = String(info?.description ?? rawContent) || '[表情]';
  } else if (type === PDD_MSG_TYPE.WITHDRAW) {
    kind = 'withdraw';
    content = String(info?.withdraw_hint ?? rawContent) || '[撤回消息]';
  } else if (type === PDD_MSG_TYPE.GOODS_SPEC) {
    kind = 'goods_spec';
    ({ content, payload } = formatStructured('goods_spec', info, rawContent));
  } else if (type === PDD_MSG_TYPE.TRANSFER) {
    kind = 'transfer';
    payload = { from_uid: fromUid, to_uid: toUid };
  } else if (type === PDD_MSG_TYPE.TEXT) {
    if (subType === PDD_SUB_TYPE.ORDER_INFO) {
      kind = 'order_info';
      ({ content, payload } = formatStructured('order_info', info, rawContent));
    } else if (subType === PDD_SUB_TYPE.GOODS_INQUIRY) {
      kind = 'goods_inquiry';
      ({ content, payload } = formatStructured('goods_inquiry', info, rawContent));
    } else if (isPlatformSystemNotice(rawContent)) {
      kind = 'system';
    } else {
      kind = 'text';
    }
  } else if (isPlatformSystemNotice(rawContent)) {
    kind = 'system';
  }

  return {
    status: 'ok',
    message: {
      msgId: msg.msg_id !== undefined && msg.msg_id !== null ? String(msg.msg_id) : '',
      nickname: String(msg.nickname ?? ''),
      fromRole,
      fromUid,
      toRole,
      toUid,
      timestamp: toTimestamp(msg.time ?? msg.ts),
      kind,
      content,
      rawContent,
      mediaUrl,
      productId: payload?.goods_id ? String(payload.goods_id) : pickStr(info,['goods_id','goodsId']) || undefined,
      skuId: pickStr(info?.data,['sku_id','skuId']) || pickStr(info,['sku_id','skuId']) || undefined,
      payload,
    },
  };
}
