// Alias locks exist even before a model or connection row exists. The namespace
// includes the normalized workspace UUID so alternative UUID spellings contend.
export async function lockModelAliases(tx, workspace, ids, shared = false) {
  const lock = shared ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  for (const id of [...new Set(ids)].sort()) {
    await tx.query('SELECT ' + lock + "(hashtext($1::uuid::text),hashtext('model-credential:' || $2))", [workspace,id]);
  }
}
