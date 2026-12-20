ALTER TABLE ledger ADD COLUMN reason text;
ALTER TABLE ledger DROP CONSTRAINT ledger_operation_check;
ALTER TABLE ledger ADD CONSTRAINT ledger_operation_check
  CHECK (operation IN ('credit', 'transfer_in', 'transfer_out', 'reserve', 'settle', 'release', 'admin_debit'));

-- The old admin endpoint generated this reference format. Task and realtime references use other formats.
UPDATE ledger SET operation = 'admin_debit'
  WHERE operation = 'settle' AND reference ~ '^admin:[0-9a-f]{8}:[0-9]{13}:[0-9a-f]{6}$';

-- During a rolling deploy an old writer must roll back instead of recording task usage.
ALTER TABLE ledger ADD CONSTRAINT ledger_admin_debit_classification
  CHECK (operation <> 'settle' OR reference !~ '^admin:[0-9a-f]{8}:[0-9]{13}:[0-9a-f]{6}$');
