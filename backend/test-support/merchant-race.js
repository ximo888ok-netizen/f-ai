import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { row, rows } from '../src/db.js';

// Pause after a real application write, while its transaction still holds its locks.
export function holdAfter(db, pattern, capturePid = Boolean(process.env.FAI_TEST_DATABASE_URL)) {
  const entered = Promise.withResolvers();
  const released = Promise.withResolvers();
  const original = db.transaction;
  const release = () => {
    clearTimeout(timer);
    db.transaction = original;
    released.resolve();
  };
  const timer = setTimeout(() => {
    entered.reject(new Error('Application did not reach the transaction checkpoint ' + pattern));
    release();
  }, 12000);
  db.transaction = run => original.call(db, tx => run({
    query: async (...args) => {
      const result = await tx.query(...args);
      if (pattern.test(args[0])) {
        db.transaction = original;
        const pid = capturePid ? (await row(tx, 'SELECT pg_backend_pid() AS pid')).pid : null;
        entered.resolve(pid);
        await released.promise;
      }
      return result;
    },
  }));
  return { entered: entered.promise, release };
}

export async function confirmContender(db, pid, expected = 1) {
  // PGlite serializes transactions inside its single connection.
  if (pid === null) return;
  assert.ok(Number.isInteger(pid));
  for (let attempt = 0; attempt < 200; attempt++) {
    const waiting = await rows(db, `SELECT pid FROM pg_stat_activity
      WHERE datname=current_database() AND $1::int=ANY(pg_blocking_pids(pid))`, [pid]);
    if (waiting.length >= expected) {
      assert.ok(waiting.every(contender => contender.pid !== pid));
      return;
    }
    await delay(25);
  }
  assert.fail('Expected an independent PostgreSQL session blocked by the open transaction');
}
