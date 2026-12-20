ALTER TABLE ops_review_schedules
  ADD COLUMN account_id uuid,
  ADD COLUMN time_zone text NOT NULL DEFAULT 'Asia/Shanghai',
  ADD COLUMN next_run_at timestamptz,
  ADD COLUMN retry_at timestamptz;

-- Old rows had no creator. An active owner can receive local-only inspection
-- results. Invalid schedules stay disabled pending an explicit correction.
UPDATE ops_review_schedules s SET account_id = (
  SELECT m.account_id FROM memberships m WHERE m.workspace_id=s.workspace_id
    AND m.role='owner' AND m.state='active' ORDER BY m.created_at,m.account_id LIMIT 1
);
UPDATE ops_review_schedules SET enabled=false,last_summary='请重新保存时间和执行账号'
  WHERE account_id IS NULL OR daily_time !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$';
UPDATE ops_review_schedules SET next_run_at =
  (((now() AT TIME ZONE time_zone)::date + daily_time::time) AT TIME ZONE time_zone)
  WHERE enabled;
CREATE INDEX ops_review_due ON ops_review_schedules (next_run_at,id) WHERE enabled;

CREATE TABLE ops_daily_schedules (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  account_id uuid NOT NULL,
  book_id uuid NOT NULL UNIQUE REFERENCES operation_books(id) ON DELETE CASCADE,
  daily_time text NOT NULL,
  time_zone text NOT NULL,
  enabled boolean NOT NULL,
  next_run_at timestamptz NOT NULL,
  retry_at timestamptz,
  last_run_at timestamptz,
  last_summary text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ops_daily_due ON ops_daily_schedules (next_run_at,id) WHERE enabled;
CREATE INDEX ops_ledger_workday ON operation_records (book_id,(details->>'day'),kind)
  WHERE kind IN ('orders','performance','traffic','reviews');

CREATE TABLE ops_schedule_runs (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  account_id uuid NOT NULL,
  schedule_id uuid NOT NULL,
  shop_id uuid,
  book_id uuid,
  kind text NOT NULL CHECK (kind IN ('scheduled','ai','daily','manual')),
  run_day date NOT NULL,
  status text NOT NULL CHECK (status IN ('retrying','succeeded','failed')),
  attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 3),
  error_code text,
  result jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((shop_id IS NOT NULL AND book_id IS NULL AND kind IN ('scheduled','ai')) OR
         (book_id IS NOT NULL AND shop_id IS NULL AND kind IN ('manual','daily'))),
  UNIQUE (workspace_id,kind,schedule_id,run_day)
);
CREATE INDEX ops_runs_workspace ON ops_schedule_runs (workspace_id,updated_at DESC,id);

CREATE TABLE ops_review_findings (
  review_id uuid PRIMARY KEY REFERENCES ops_reviews(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES ops_schedule_runs(id),
  source text NOT NULL CHECK (source IN ('rule','prior-analysis')),
  recommendation text NOT NULL CHECK (recommendation IN ('verify-evidence','service-follow-up','needs-analysis')),
  report_type text,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','reviewed','dismissed')),
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ops_findings_inbox ON ops_review_findings (workspace_id,shop_id,state,created_at DESC,review_id);
