ALTER TABLE cs_shops ADD COLUMN IF NOT EXISTS account_role text NOT NULL DEFAULT 'cs' CHECK (account_role IN ('cs','ops'));

ALTER TABLE cs_shops DROP CONSTRAINT IF EXISTS cs_shops_workspace_id_platform_platform_shop_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS cs_shops_ws_plat_shop_role_idx ON cs_shops (workspace_id, platform, platform_shop_id, account_role);

CREATE TABLE IF NOT EXISTS ops_enroll_records (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  activity_id text NOT NULL,
  activity_name text NOT NULL DEFAULT '',
  goods_id text NOT NULL,
  goods_name text NOT NULL DEFAULT '',
  enroll_price integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',
  message text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ops_enroll_records_ws_shop_idx ON ops_enroll_records (workspace_id, shop_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ops_review_schedules (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('scheduled','ai')),
  daily_time text NOT NULL DEFAULT '09:00',
  report_type text NOT NULL DEFAULT '8',
  template text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT false,
  last_run_at timestamptz,
  last_summary text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, mode)
);

CREATE TABLE IF NOT EXISTS ops_invite_templates (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  platform text NOT NULL DEFAULT 'all' CHECK (platform IN ('all','pdd','douyin','qianniu')),
  name text NOT NULL,
  content text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ops_invite_blacklist (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  platform text NOT NULL,
  buyer_uid text NOT NULL,
  buyer_nick text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, buyer_uid)
);

CREATE TABLE IF NOT EXISTS ops_kol_darens (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  daren_uid text NOT NULL,
  nickname text NOT NULL DEFAULT '',
  douyin_id text NOT NULL DEFAULT '',
  fans_count integer NOT NULL DEFAULT 0,
  gmv_30d text NOT NULL DEFAULT '',
  category text NOT NULL DEFAULT '',
  wechat text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'none' CHECK (status IN ('none','revealed','added','skipped','failed')),
  pitch_draft text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, daren_uid)
);
