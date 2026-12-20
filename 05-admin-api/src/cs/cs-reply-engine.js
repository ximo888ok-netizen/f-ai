import { listCsRules } from './cs-ops-store.js';

const NO_REPLY_KINDS = new Set(['withdraw', 'system', 'auth']);

const SENTIMENT_PATTERNS = [
  { level: 'angry', keywords: [/投诉/, /差评/, /曝光/, /工商/, /12315/, /消协/, /骗子/, /坑人/, /坑爹/, /(?:恶心|太差|垃圾)/, /(?:!!!|！！！){2,}/, /滚/, /sb/i] },
  { level: 'anxious', keywords: [/急/, /催/, /还没到/, /怎么还/, /多久/, /到底/, /快点/, /赶紧/, /等多久/, /还没发/, /还没收到/, /什么时候/] },
  { level: 'disappointed', keywords: [/算了/, /不要了/, /退货/, /退款/, /太慢/, /等不了/, /失望/, /不买了/] },
  { level: 'positive', keywords: [/谢谢/, /感谢/, /好评/, /喜欢/, /不错/, /满意/, /辛苦了/] },
];

const SENTIMENT_HINTS = {
  angry: '⚠️ 客户当前情绪愤怒，请优先诚恳安抚、先道歉再解决问题；如无法处理请主动建议转人工。',
  anxious: '⚠️ 客户当前情绪焦虑，请直接给出可核查的明确答复（如发货进度/承诺时效），语气简短清晰。',
  disappointed: '⚠️ 客户情绪失望、有退货倾向，请先共情安抚，再说明可行处理方案。',
  positive: '客户情绪积极，请友好礼貌互动。',
  neutral: '',
};

export function scoreSentiment(content) {
  const text = String(content ?? '').trim();
  if (!text) return { level: 'neutral', intensity: 0, hint: '' };
  for (const { level, keywords } of SENTIMENT_PATTERNS) {
    let hits = 0;
    for (const kw of keywords) if (kw.test(text)) hits += 1;
    if (hits > 0) return { level, intensity: Math.min(3, hits), hint: SENTIMENT_HINTS[level] };
  }
  return { level: 'neutral', intensity: 0, hint: '' };
}

export const shouldOverrideKeywordForAi = sentiment => sentiment?.level === 'angry' && sentiment.intensity >= 2;

export class RiskControl {
  constructor(cfg = {}) {
    this.config = {
      perSessionWindow: cfg.perSessionWindow ?? 60,
      perSessionMaxReply: cfg.perSessionMaxReply ?? 5,
      perShopWindow: cfg.perShopWindow ?? 60,
      perShopMaxReply: cfg.perShopMaxReply ?? 40,
    };
    this.sessionMap = new Map();
    this.shopMap = new Map();
  }

  evaluate(key, map, windowSec, maxReply, now, scope) {
    const st = map.get(key);
    if (!st || (now - st.windowStart) / 1000 >= windowSec) return { allowed: true };
    if (st.count >= maxReply) {
      return { allowed: false, scope, reason: `单${scope === 'session' ? '会话' : '店铺'}${windowSec}秒窗口回复已达上限（${st.count}/${maxReply}）` };
    }
    return { allowed: true };
  }

  bump(key, map, windowSec, now) {
    const st = map.get(key);
    if (!st || (now - st.windowStart) / 1000 >= windowSec) map.set(key, { count: 1, windowStart: now });
    else st.count += 1;
  }

  unbump(key, map) {
    const st = map.get(key);
    if (!st) return;
    if (st.count <= 1) map.delete(key);
    else st.count -= 1;
  }

  check(ctx) {
    const now = Date.now();
    const s = this.evaluate(`${ctx.shopId}:${ctx.senderId}`, this.sessionMap, this.config.perSessionWindow, this.config.perSessionMaxReply, now, 'session');
    if (!s.allowed) return s;
    return this.evaluate(ctx.shopId, this.shopMap, this.config.perShopWindow, this.config.perShopMaxReply, now, 'shop');
  }

  consume(ctx) {
    const now = Date.now();
    this.bump(`${ctx.shopId}:${ctx.senderId}`, this.sessionMap, this.config.perSessionWindow, now);
    this.bump(ctx.shopId, this.shopMap, this.config.perShopWindow, now);
  }

  release(ctx) {
    this.unbump(`${ctx.shopId}:${ctx.senderId}`, this.sessionMap);
    this.unbump(ctx.shopId, this.shopMap);
  }
}

export class AiGate {
  constructor(globalMax = 48, perShopMax = 8, queueCap = 200) {
    this.globalMax = globalMax;
    this.perShopMax = perShopMax;
    this.queueCap = queueCap;
    this.activeGlobal = 0;
    this.activeShop = new Map();
    this.queue = [];
    this.rejected = 0;
  }

  drain() {
    for (let i = 0; i < this.queue.length; i += 1) {
      if (this.activeGlobal >= this.globalMax) break;
      const item = this.queue[i];
      if ((this.activeShop.get(item.shopId) ?? 0) >= this.perShopMax) continue;
      this.queue.splice(i, 1);
      i -= 1;
      this.runTask(item.shopId, item.fn, item.resolve, item.reject);
    }
  }

  runTask(shopId, fn, resolve, reject) {
    this.activeGlobal += 1;
    this.activeShop.set(shopId, (this.activeShop.get(shopId) ?? 0) + 1);
    Promise.resolve().then(fn).then(resolve, reject).finally(() => {
      this.activeGlobal -= 1;
      const left = (this.activeShop.get(shopId) ?? 1) - 1;
      if (left <= 0) this.activeShop.delete(shopId);
      else this.activeShop.set(shopId, left);
      this.drain();
    });
  }

  take(shopId, fn) {
    if (this.activeGlobal < this.globalMax && (this.activeShop.get(shopId) ?? 0) < this.perShopMax) {
      return new Promise((resolve, reject) => this.runTask(shopId, fn, resolve, reject));
    }
    if (this.queue.length >= this.queueCap) {
      this.rejected += 1;
      return Promise.reject(new Error('AI 并发队列已满'));
    }
    return new Promise((resolve, reject) => {
      this.queue.push({ shopId, fn, resolve, reject });
    });
  }

  stats() {
    return { activeGlobal: this.activeGlobal, queued: this.queue.length, rejected: this.rejected };
  }
}

export function isWithinBusinessHours(settings = {}, now = new Date()) {
  const hours = settings?.businessHours;
  if (!hours?.enabled) return true;
  const start = hours.start ?? '09:00';
  const end = hours.end ?? '22:00';
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return start <= end ? (hhmm >= start && hhmm <= end) : (hhmm >= start || hhmm <= end);
}

function ruleMatches(rule, text) {
  if (!text) return false;
  const target = String(text);
  const pat = String(rule.pattern ?? '').trim();
  if (!pat) return false;
  if (rule.matchMode === 'exact') return target.trim().toLowerCase() === pat.toLowerCase();
  if (rule.matchMode === 'regex') {
    try { return new RegExp(pat, 'i').test(target); } catch { return false; }
  }
  return target.toLowerCase().includes(pat.toLowerCase());
}

export function createReplyEngine({ db, workspaceId, riskControl = new RiskControl(), aiGate = new AiGate(), agent = null, hoursCheck, onRiskLog, onAiFallback }) {
  const repliedOnceSet = new Set();

  function accept(ctx, content, level, reason) {
    riskControl.consume(ctx);
    return { shouldReply: true, content, level, reason, sentiment: ctx.sentiment };
  }

  async function process(ctx) {
    if (ctx.kind && NO_REPLY_KINDS.has(ctx.kind)) {
      return { shouldReply: false, level: 'no-match', reason: `消息类别 ${ctx.kind} 无需回复` };
    }
    const rules = (await listCsRules(db, workspaceId, { shopId: ctx.shopId })).filter(r => r.enabled);
    const byType = type => rules.filter(r => r.ruleType === type);

    if (byType('blacklist').some(r => r.pattern === ctx.senderId || ruleMatches(r, ctx.senderId))) {
      return { shouldReply: false, level: 'blacklist', reason: '发送方在黑名单中，忽略消息' };
    }
    if (byType('filter').some(r => ruleMatches(r, ctx.content))) {
      return { shouldReply: false, level: 'filtered', reason: '消息命中过滤规则，忽略' };
    }
    const withinHours = hoursCheck ? hoursCheck(ctx) : isWithinBusinessHours(ctx.shopSettings);
    if (!withinHours) {
      return { shouldReply: false, level: 'off-hours', reason: '当前不在营业时间内，不自动回复' };
    }
    const risk = riskControl.check(ctx);
    if (!risk.allowed) {
      await onRiskLog?.(ctx, risk.reason);
      return { shouldReply: false, level: 'risk', reason: risk.reason };
    }
    const sentiment = scoreSentiment(ctx.content);
    ctx.sentiment = sentiment;
    const proof = ctx.resolve && ctx.aiEnabled ? await ctx.resolve() : null;
    if (proof?.text) return { ...accept(ctx,proof.text,'knowledge','依据客服资料回复'), source:proof.source };
    if (proof?.blocked && (proof.blocked!=='cs_no_evidence' || !proof.allowRules)) {
      return {shouldReply:false,blocked:proof.blocked};
    }

    const kwHit = byType('keyword').find(r => ruleMatches(r, ctx.content));
    if (kwHit && !(shouldOverrideKeywordForAi(sentiment) && agent && ctx.aiEnabled)) {
      repliedOnceSet.add(`${ctx.shopId}:${ctx.senderId}`);
      return accept(ctx, kwHit.reply, 'keyword', `命中关键词规则 ${kwHit.pattern}`);
    }
    const prodHit = byType('product').find(r => r.productId && r.productId === ctx.productId && !ctx.skuId && (!r.pattern || ruleMatches(r, ctx.content)));
    if (prodHit) {
      repliedOnceSet.add(`${ctx.shopId}:${ctx.senderId}`);
      return accept(ctx, prodHit.reply, 'product', `命中商品专属规则`);
    }

    if (proof?.blocked) return {shouldReply:false,blocked:proof.blocked};
    const canAi = agent && ctx.aiEnabled !== false && !(ctx.kind && ['image', 'video'].includes(ctx.kind) && !ctx.mediaUrl);
    if (canAi) {
      let consumed = false;
      try {
        const aiText = await aiGate.take(ctx.shopId, async () => {
          riskControl.consume(ctx);
          consumed = true;
          return agent.reply(ctx);
        });
        if (aiText) {
          repliedOnceSet.add(`${ctx.shopId}:${ctx.senderId}`);
          return { shouldReply: true, content: aiText, level: 'ai', reason: 'AI 客服生成回复', sentiment, ...(proof?.order?{order:true}:{}) };
        }
        riskControl.release(ctx);
        consumed = false;
      } catch (err) {
        if (consumed) riskControl.release(ctx);
        await onAiFallback?.(ctx, err instanceof Error ? err : new Error(String(err)));
      }
    }

    if (proof?.order) return {shouldReply:false,blocked:'cs_no_evidence'};
    const defRule = byType('default')[0];
    if (defRule?.reply) {
      const key = `${ctx.shopId}:${ctx.senderId}`;
      if (defRule.replyOnce && repliedOnceSet.has(key)) {
        return { shouldReply: false, level: 'no-match', reason: '默认回复仅一次且已回复过，跳过' };
      }
      repliedOnceSet.add(key);
      return accept(ctx, defRule.reply, 'default', '使用默认回复');
    }
    return { shouldReply: false, level: 'no-match', reason: '无匹配规则，不回复' };
  }

  return { process, riskControl, aiGate, repliedOnceSet };
}
