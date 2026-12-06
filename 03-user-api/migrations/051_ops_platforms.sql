CREATE TABLE IF NOT EXISTS ops_reviews (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  platform text NOT NULL,
  review_id text NOT NULL,
  order_sn text NOT NULL DEFAULT '',
  goods_id text NOT NULL DEFAULT '',
  goods_name text NOT NULL DEFAULT '',
  score integer NOT NULL DEFAULT 5,
  content text NOT NULL DEFAULT '',
  images jsonb NOT NULL DEFAULT '[]'::jsonb,
  reply_text text NOT NULL DEFAULT '',
  reply_status integer NOT NULL DEFAULT 0,
  is_reported boolean NOT NULL DEFAULT false,
  report_type text NOT NULL DEFAULT '',
  report_reason text NOT NULL DEFAULT '',
  ai_draft text NOT NULL DEFAULT '',
  ai_report_analysis jsonb NOT NULL DEFAULT '{}'::jsonb,
  review_time text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, review_id)
);

CREATE INDEX IF NOT EXISTS ops_reviews_ws_shop_idx ON ops_reviews (workspace_id, shop_id, score, updated_at DESC);

CREATE TABLE IF NOT EXISTS ops_invites (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  platform text NOT NULL,
  order_id text NOT NULL,
  buyer_uid text NOT NULL DEFAULT '',
  buyer_nick text NOT NULL DEFAULT '',
  buyer_encode_id text NOT NULL DEFAULT '',
  product_name text NOT NULL DEFAULT '',
  content text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending',
  sent_at timestamptz,
  error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, order_id)
);

CREATE INDEX IF NOT EXISTS ops_invites_ws_shop_idx ON ops_invites (workspace_id, shop_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS ops_optimization_history (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  shop_id uuid REFERENCES cs_shops(id) ON DELETE SET NULL,
  platform text NOT NULL DEFAULT 'pdd',
  kind text NOT NULL,
  input_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  output_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  synced_to_kb boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ops_history_ws_idx ON ops_optimization_history (workspace_id, created_at DESC);
