
import { loadEnvFile } from 'node:process';
import { config, isUuid } from './config.js';
import { backupDatabases, restoreDatabases } from './database-archive.js';
import { backupOffsite, restoreOffsite, verifyOffsite } from './offsite-backup.js';
import { migrate, migrationFiles, postgres } from './db.js';
import { provisionCredits } from './wallet.js';
import { cutoverWorkspace } from './workspace-cutover.js';
import { assertControlDatabase, workspaceDatabaseRouter } from './workspace-database.js';

try {
  loadEnvFile();
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const [, , command, workspaceId, accountId, value, reference, source] = process.argv;
const offsite = ['offsite-backup','verify-offsite','restore-offsite'].includes(command);
const env = { ...process.env };
// The offsite key is consumed by Node only. Archive utilities inherit process.env.
delete process.env.FAI_OFFSITE_BACKUP_KEY;
const settings = offsite ? null : config();
if (offsite) {
  if (!workspaceId || (command === 'restore-offsite' ? accountId !== '--confirm-empty-targets' || value !== undefined : accountId !== undefined)) {
    throw new Error('Use offsite-backup <id>, verify-offsite <id> or restore-offsite <id> --confirm-empty-targets');
  }
  try {
    const result = command === 'verify-offsite' ? await verifyOffsite(workspaceId, env)
      : command === 'offsite-backup' ? await backupOffsite(config(), workspaceId, env)
      : await restoreOffsite(config(), workspaceId, env);
    console.log(JSON.stringify(result));
  } catch {
    console.error('Offsite operation failed. Check the volume, unused backup ID, independent key, archive integrity and empty restore targets.');
    process.exitCode = 1;
  }
} else if (command==='backup' || command==='restore-backup') {
  if (!workspaceId || (command==='backup'?accountId!==undefined:accountId!=='--confirm-empty-targets' || value!==undefined)) {
    throw new Error('Use backup <directory> or restore-backup <directory> --confirm-empty-targets');
  }
  const result=command==='backup'?await backupDatabases(settings,workspaceId):await restoreDatabases(settings,workspaceId);
  console.log(JSON.stringify(result));
} else {
  const db = postgres(settings.databaseUrl);
  const dedicatedDatabases = new Map([...settings.dedicatedDatabases].map(([key,url])=>[key,postgres(url)]));
  try {
    if (command === 'migrate') {
      await migrate(db);
      await assertControlDatabase(db);
      for (const pool of dedicatedDatabases.values()) await migrate(pool);
      console.log('Database migrations applied');
    } else if (command === 'workspace-cutover') {
      const target = dedicatedDatabases.get(accountId);
      if (!isUuid(workspaceId) || !target || value !== '--confirm') {
        throw new Error('Usage: npm run workspace:cutover -- <workspace-id> <database-alias> --confirm');
      }
      await assertControlDatabase(db);
      console.log(JSON.stringify(await cutoverWorkspace(db,target,workspaceId.toLowerCase(),accountId)));
    } else if (command === 'membership') {
      const expiry = reference ? new Date(reference) : null;
      if (!isUuid(workspaceId) || !isUuid(accountId) || !value?.trim() || value.length > 80 ||
          (reference && (!/^\d{4}-\d{2}-\d{2}T/.test(reference) || !Number.isFinite(expiry.getTime())))) {
        throw Error('Usage: node src/admin.js membership <workspace-id> <account-id> <verified-plan-name> [ISO-expiry]');
      }
      await assertControlDatabase(db);
      const router = workspaceDatabaseRouter(db,dedicatedDatabases,await migrationFiles());
      const target = await router.forWorkspace(workspaceId);
      const result = await target.query('UPDATE wallets SET plan_name=$3,plan_expires_at=$4 WHERE workspace_id=$1 AND account_id=$2 RETURNING plan_name,plan_expires_at',[workspaceId,accountId,value.trim(),expiry]);
      if (!result.rows.length) throw Error('Wallet not found');
      console.log(JSON.stringify(result.rows[0]));
    } else if (command === 'credits') {
      const amount = Number(value);
      if (!isUuid(workspaceId) || !isUuid(accountId) || !Number.isInteger(amount) || amount < 1 || amount > 1000000
        || (source !== undefined && !['base','reward'].includes(source)) || typeof reference !== 'string' || !/^[A-Za-z0-9_.:-]{1,100}$/.test(reference)) {
        throw new Error('Usage: npm run credits -- <workspace-id> <account-id> <amount> <external-reference> [base|reward]');
      }
      await assertControlDatabase(db);
      const router = workspaceDatabaseRouter(db,dedicatedDatabases,await migrationFiles());
      const wallet = await provisionCredits(await router.forWorkspace(workspaceId), workspaceId, accountId, amount, reference, source ?? null);
      console.log(JSON.stringify(wallet));
    } else {
      throw new Error('Use npm run migrate, workspace:cutover or credits');
    }
  } finally {
    await Promise.all([db.close(), ...[...dedicatedDatabases.values()].map(pool=>pool.close())]);
  }
}
