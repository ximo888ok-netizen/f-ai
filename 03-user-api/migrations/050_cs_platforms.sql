CREATE TABLE cs_shops (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('pdd','douyin','qianniu')),
  platform_shop_id text NOT NULL,
  shop_name text NOT NULL DEFAULT '',
  shop_logo text NOT NULL DEFAULT '',
  account_name text NOT NULL DEFAULT '',
  platform_user_id text NOT NULL DEFAULT '',
  cookie_cipher text,
  password_cipher text,
  cookie_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'logged_out' CHECK (status IN ('logged_out','logged_in','expired','error')),
  ai_enabled boolean NOT NULL DEFAULT false,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_login_at timestamptz,
  last_checked_at timestamptz,
  last_error text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, platform, platform_shop_id)
);

CREATE TABLE cs_conversations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('pdd','douyin','qianniu')),
  customer_uid text NOT NULL,
  customer_name text NOT NULL DEFAULT '',
  conversation_key text NOT NULL,
  last_message text NOT NULL DEFAULT '',
  last_direction text NOT NULL DEFAULT 'in',
  unread_count integer NOT NULL DEFAULT 0,
  handoff_active boolean NOT NULL DEFAULT false,
  handoff_reason text NOT NULL DEFAULT '',
  handoff_at timestamptz,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, conversation_key)
);

CREATE TABLE cs_messages (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES cs_conversations(id) ON DELETE CASCADE,
  customer_uid text NOT NULL,
  msg_id text NOT NULL DEFAULT '',
  direction text NOT NULL CHECK (direction IN ('in','out')),
  msg_type text NOT NULL DEFAULT 'text',
  content text NOT NULL,
  raw_content text NOT NULL DEFAULT '',
  media_url text NOT NULL DEFAULT '',
  replied_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX cs_messages_shop_msgid_idx ON cs_messages (shop_id, msg_id) WHERE msg_id <> '';
CREATE INDEX cs_messages_conv_time_idx ON cs_messages (conversation_id, created_at DESC);

CREATE TABLE cs_sync_state (
  shop_id uuid PRIMARY KEY REFERENCES cs_shops(id) ON DELETE CASCADE,
  last_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cs_sync_gaps (
  id bigserial PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  from_seq bigint NOT NULL,
  to_seq bigint NOT NULL,
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cs_rules (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  shop_id uuid REFERENCES cs_shops(id) ON DELETE CASCADE,
  rule_type text NOT NULL CHECK (rule_type IN ('blacklist','filter','keyword','product','transfer','handoff','default')),
  match_mode text NOT NULL DEFAULT 'contains',
  pattern text NOT NULL DEFAULT '',
  product_id text NOT NULL DEFAULT '',
  reply text NOT NULL DEFAULT '',
  reply_once boolean NOT NULL DEFAULT false,
  priority integer NOT NULL DEFAULT 100,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cs_risk_logs (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  category text NOT NULL,
  reason text NOT NULL,
  detail text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cs_tickets (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  customer_uid text NOT NULL,
  issue text NOT NULL,
  order_sn text NOT NULL DEFAULT '',
  ai_attempt text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cs_agent_memories (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  customer_uid text NOT NULL DEFAULT '',
  trigger_reason text NOT NULL DEFAULT '',
  customer_question text NOT NULL,
  human_reply text NOT NULL,
  session_context text NOT NULL DEFAULT '',
  hit_count integer NOT NULL DEFAULT 0,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cs_knowledge (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  shop_id uuid REFERENCES cs_shops(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('pdd','douyin','qianniu')),
  kind text NOT NULL CHECK (kind IN ('faq','product')),
  goods_id text NOT NULL DEFAULT '',
  title text NOT NULL,
  content text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
