import { row, rows } from '../db.js';
import { notFound } from '../http.js';

// Keep amount totals as decimal strings in minor units. SKU performance and
// order payments measure different things, so they must never be added together.
const dayMetrics = `SELECT details->>'day' AS day,
  count(*) FILTER (WHERE kind='orders')::int AS "recordedOrders",
  count(*) FILTER (WHERE kind='orders' AND details->>'status'<>'已取消')::int AS orders,
  count(details->>'paidMinor') FILTER (WHERE kind='orders' AND details->>'status'<>'已取消')::int AS "paidOrders",
  sum((details->>'paidMinor')::bigint) FILTER (WHERE kind='orders' AND details->>'status'<>'已取消')::text AS "paidMinor",
  sum((details->>'units')::bigint) FILTER (WHERE kind='orders' AND details->>'status'<>'已取消')::text AS units,
  count(*) FILTER (WHERE kind='reviews' AND (details->>'stars')::int BETWEEN 1 AND 3)::int AS "lowReviews",
  sum((details->>'views')::bigint) FILTER (WHERE kind='traffic')::text AS "channelViews",
  sum((details->>'visitors')::bigint) FILTER (WHERE kind='performance')::text AS visitors,
  sum((details->>'buyers')::bigint) FILTER (WHERE kind='performance')::text AS buyers,
  sum((details->>'salesMinor')::bigint) FILTER (WHERE kind='performance')::text AS "salesMinor",
  round(sum((details->>'buyers')::bigint)*100/nullif(sum((details->>'visitors')::bigint),0),2)::float8 AS "conversionPercent"
  FROM operation_records WHERE book_id=$1 AND kind IN ('orders','performance','traffic','reviews')
    AND details->>'day' IN ($2,$3) GROUP BY details->>'day'`;

// Stock, tickets and fulfillment have mutable statuses. These counts are a
// snapshot at generation time, not invented historical inventory data.
const snapshot = `SELECT
  count(*) FILTER (WHERE kind='inventory' AND (details->>'stock')::int <= (details->>'threshold')::int)::int AS "lowStock",
  count(*) FILTER (WHERE kind='orders' AND details->>'status'='待发货' AND details->>'shipBy'<$2)::int AS "lateOrders",
  count(*) FILTER (WHERE kind='tickets' AND details->>'status'<>'已结案' AND details->>'due'<$2)::int AS "lateTickets",
  count(*) FILTER (WHERE kind='shipments' AND details->>'status'='物流异常')::int AS "shippingExceptions",
  count(*) FILTER (WHERE kind='returns' AND details->>'status'<>'已结案')::int AS "openReturns"
  FROM operation_records WHERE book_id=$1 AND kind IN ('inventory','orders','tickets','shipments','returns')`;

export function diagnoseDaily(current, previous, pending) {
  const alerts = [];
  const signal = (code, count, action) => {
    if (count > 0) alerts.push({ code, count, action });
  };
  signal('LOW_STOCK', pending.lowStock, '复核库存并制定补货计划');
  signal('LATE_ORDERS', pending.lateOrders, '核对超期未发货订单');
  signal('LATE_TICKETS', pending.lateTickets, '处理已逾期工单');
  signal('SHIPPING_EXCEPTIONS', pending.shippingExceptions, '核查异常物流并联系承运商');
  signal('OPEN_RETURNS', pending.openReturns, '检查待处理售后');
  signal('LOW_REVIEWS', current?.lowReviews, '复核差评原因并准备服务回复');
  signal('MISSING_PAYMENTS', current ? current.orders - current.paidOrders : 0, '补齐订单实付金额后再核对收入');
  if (!current) alerts.push({ code: 'NO_DAY_DATA', action: '导入当日数据，缺失数据不能视作零成交' });
  const drop = (name, code, action) => {
    const value = current?.[name], prior = previous?.[name];
    if (value == null || !(Number(prior) > 0)) return;
    const change = (Number(prior) - Number(value)) / Number(prior);
    if (change >= 0.2) alerts.push({ code, action, dropPercent: Math.round(change * 10000) / 100 });
  };
  drop('visitors', 'VISITOR_DROP', '核查访客下滑的商品和渠道');
  drop('conversionPercent', 'CONVERSION_DROP', '复盘价格、详情页和购买路径');
  drop('salesMinor', 'SALES_DROP', '核对商品成交下降原因');
  return alerts;
}

export async function requireBook(tx, workspaceId, bookId) {
  const present = await row(tx, 'SELECT id FROM operation_books WHERE workspace_id=$1 AND id=$2 FOR SHARE', [workspaceId, bookId]);
  if (!present) throw notFound('Ledger');
}

export async function dailyReport(tx, workspaceId, bookId, day, asOf) {
  await requireBook(tx, workspaceId, bookId);
  const previousDay = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
  const data = await rows(tx, dayMetrics, [bookId, day, previousDay]);
  const current = data.find(d => d.day === day) ?? null;
  const previous = data.find(d => d.day === previousDay) ?? null;
  const pending = await row(tx, snapshot, [bookId, asOf]);
  const lowStockSkus = await rows(tx, `SELECT reference AS sku, (details->>'stock')::int AS stock,
      (details->>'threshold')::int AS threshold, details->>'day' AS "countedOn"
    FROM operation_records WHERE book_id=$1 AND kind='inventory'
      AND (details->>'stock')::int <= (details->>'threshold')::int
    ORDER BY (details->>'stock')::int,reference LIMIT 20`, [bookId]);
  const decliningSkus = await rows(tx, `SELECT c.details->>'sku' AS sku,
      (c.details->>'visitors')::int AS visitors, (p.details->>'visitors')::int AS "priorVisitors"
    FROM operation_records c JOIN operation_records p ON p.book_id=c.book_id
      AND p.kind='performance' AND p.details->>'sku'=c.details->>'sku' AND p.details->>'day'=$3
    WHERE c.book_id=$1 AND c.kind='performance' AND c.details->>'day'=$2
      AND (p.details->>'visitors')::int>0 AND (c.details->>'visitors')::int <= (p.details->>'visitors')::int * 0.8
    ORDER BY (p.details->>'visitors')::int - (c.details->>'visitors')::int DESC, sku LIMIT 20`, [bookId, day, previousDay]);
  return { source: 'local-ledger', bookId, day, previousDay, current, previous, decliningSkus,
    snapshot: { asOf, ...pending, lowStockSkus }, alerts: diagnoseDaily(current, previous, pending) };
}
