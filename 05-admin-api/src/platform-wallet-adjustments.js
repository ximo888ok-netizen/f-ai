import { row } from './db.js';
import { ApiError, integer, invalid, notFound, object, route, text, uuid } from './http.js';

const endpoint = '/v1/platform/users/:accountId/credits';
const options = { tenant: false, tags: ['Cloud Superadmin'], params: object({ accountId: uuid }) };

const unavailable = () => new ApiError(409, 'CREDIT_WORKSPACE_UNAVAILABLE', '请选择该账号仍有效的工作区。');

async function withMembership(control, router, workspaceId, accountId, readOrWrite) {
  if (!await row(control, 'SELECT 1 FROM memberships WHERE workspace_id=$1 AND account_id=$2', [workspaceId, accountId])) {
    throw unavailable();
  }
  const target = await router.forWorkspace(workspaceId);
  return control.transaction(async identity => {
    // Cutover takes an exclusive workspace lock before installing its durable route.
    const member = await row(identity, `SELECT m.state FROM memberships m JOIN workspaces w ON w.id=m.workspace_id
      WHERE w.id=$1 AND m.account_id=$2 FOR SHARE OF w,m`, [workspaceId, accountId]);
    if (!member) throw unavailable();
    const binding = await row(identity, 'SELECT state FROM workspace_database_routes WHERE workspace_id=$1', [workspaceId]);
    if (Boolean(binding) !== (target !== control) || (binding && binding.state !== 'active')) {
      throw new ApiError(503, 'WORKSPACE_DATABASE_UNAVAILABLE', '工作区数据库正在切换，请使用原操作重试。');
    }
    return target === control ? readOrWrite(identity, member) : target.transaction(tx => readOrWrite(tx, member));
  });
}

async function walletAt(tx, key, lock = false) {
  const wallet = await row(tx, 'SELECT balance,reserved FROM wallets WHERE workspace_id=$1 AND account_id=$2' + (lock ? ' FOR UPDATE' : ''), key);
  if (!wallet) throw notFound('Wallet');
  return wallet;
}

function walletResult(workspaceId, accountId, wallet) {
  return { workspaceId, accountId, balance: wallet.balance, reserved: wallet.reserved, available: wallet.balance - wallet.reserved };
}

export function registerPlatformWalletAdjustments(app, control, requireSuperAdmin) {
  const router = app.workspaceDatabaseRouter;
  route(app, 'GET', endpoint, {
    ...options, summary: 'Read an active user wallet in the selected workspace', querystring: object({ workspaceId: uuid }),
  }, async request => {
    requireSuperAdmin(request);
    const workspaceId = request.query.workspaceId.toLowerCase();
    const accountId = request.params.accountId.toLowerCase();
    return withMembership(control, router, workspaceId, accountId, async (tx, member) => {
      if (member.state !== 'active') throw unavailable();
      return walletResult(workspaceId, accountId, await walletAt(tx, [workspaceId, accountId]));
    });
  });

  route(app, 'POST', endpoint, {
    ...options, summary: 'Apply one credit adjustment to the selected workspace wallet',
    body: object({ workspaceId: uuid, operationId: uuid, delta: integer(-10000000, 10000000), reason: text(200, 0) },
      ['workspaceId', 'operationId', 'delta']),
  }, async request => {
    const actor = requireSuperAdmin(request);
    const accountId = request.params.accountId.toLowerCase();
    const workspaceId = request.body.workspaceId.toLowerCase();
    const operationId = request.body.operationId.toLowerCase();
    const { delta } = request.body;
    const reason = request.body.reason?.trim() || '管理员手动调整';
    if (!delta) throw invalid('积分变动不能为 0');

    const key = [workspaceId, accountId];
    const reference = 'admin-credit:' + actor.id + ':' + operationId;
    const operation = delta > 0 ? 'credit' : 'admin_debit';
    const amount = Math.abs(delta);
    return withMembership(control, router, workspaceId, accountId, async (tx, member) => {
      const wallet = await walletAt(tx, key, true);
      const receipt = await row(tx, `SELECT operation,amount,reason FROM ledger
        WHERE workspace_id=$1 AND account_id=$2 AND reference=$3 AND operation IN ('credit','admin_debit')`, [...key, reference]);
      if (receipt) {
        if (receipt.operation !== operation || receipt.amount !== amount || receipt.reason !== reason) {
          throw new ApiError(409, 'CREDIT_REFERENCE_CONFLICT', '该操作编号已用于不同的积分调整。');
        }
        return { ...walletResult(workspaceId, accountId, wallet), delta, reason, operationId, replayed: true };
      }

      if (member.state !== 'active') throw unavailable();
      const nextBalance = wallet.balance + delta;
      if (nextBalance < wallet.reserved || nextBalance < 0) {
        throw new ApiError(409, 'INSUFFICIENT_CREDITS', '调整后余额不能低于已冻结积分或 0');
      }
      if (nextBalance > 2147483647) throw new ApiError(409, 'CREDIT_LIMIT_EXCEEDED', '超出积分上限');
      await tx.query('UPDATE wallets SET balance=$3 WHERE workspace_id=$1 AND account_id=$2', [...key, nextBalance]);
      await tx.query('INSERT INTO ledger (workspace_id,account_id,reference,operation,amount,reason) VALUES ($1,$2,$3,$4,$5,$6)',
        [...key, reference, operation, amount, reason]);
      return { ...walletResult(workspaceId, accountId, { ...wallet, balance: nextBalance }), delta, reason, operationId, replayed: false };
    });
  });
}
