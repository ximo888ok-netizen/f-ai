ALTER TABLE accounts ADD COLUMN mobile_access boolean NOT NULL DEFAULT false;
ALTER TABLE sessions ADD COLUMN mobile boolean NOT NULL DEFAULT false;
CREATE INDEX sessions_mobile_account ON sessions(account_id) WHERE mobile;

ALTER TABLE wallets
  ADD COLUMN base_balance integer NOT NULL DEFAULT 0 CHECK (base_balance >= 0),
  ADD COLUMN reward_balance integer NOT NULL DEFAULT 0 CHECK (reward_balance >= 0),
  ADD CONSTRAINT wallet_classified_balance CHECK (base_balance::bigint + reward_balance <= balance),
  ADD COLUMN plan_name text,
  ADD COLUMN plan_expires_at timestamptz;
ALTER TABLE ledger ADD COLUMN credit_source text CHECK (credit_source IN ('base','reward'));
