import { row } from './db.js';
import { notFound, route } from './http.js';

const editions = {personal:'个人版',enterprise:'企业版',agent:'代理版'};

function merchantUrl(value, name) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw Error(name + ' must be an HTTPS merchant portal URL');
  return url.href;
}

export function registerCreditMembership(app, db, testAccount) {
  const upgradeUrl = merchantUrl(process.env.FAI_MEMBERSHIP_PORTAL_URL, 'FAI_MEMBERSHIP_PORTAL_URL');
  const purchaseUrl = merchantUrl(process.env.FAI_CREDITS_PORTAL_URL, 'FAI_CREDITS_PORTAL_URL');
  route(app,'GET','/v1/credits/membership',{tags:['Credits'],summary:'Read your current plan and classified credit balance'}, async request => {
    const {workspaceId,accountId,kind} = request.context;
    const wallet = await row(db,`SELECT w.balance,w.reserved,w.balance-w.reserved AS available,
      w.base_balance AS base,w.reward_balance AS reward,w.balance-w.base_balance-w.reward_balance AS unclassified,
      CASE WHEN w.plan_expires_at IS NULL OR w.plan_expires_at>now() THEN w.plan_name END AS plan,
      CASE WHEN w.plan_expires_at>now() THEN w.plan_expires_at END AS "expiresAt",
      w.task_limit AS "spendingLimit",l.spent,l.updated AS "updatedAt"
      FROM wallets w CROSS JOIN LATERAL (SELECT COALESCE(sum(amount) FILTER (WHERE operation='settle'),0)::text AS spent,
        max(created_at) AS updated FROM ledger WHERE workspace_id=w.workspace_id AND account_id=w.account_id) l
      WHERE w.workspace_id=$1 AND w.account_id=$2`,[workspaceId,accountId]);
    if (!wallet) throw notFound('Wallet');
    const localTrial = accountId === testAccount;
    return {...wallet,plan:wallet.plan ?? (localTrial ? '本机体验版' : editions[kind]),upgradeUrl:localTrial ? null : upgradeUrl,
      purchaseUrl:localTrial ? null : purchaseUrl};
  });
}
