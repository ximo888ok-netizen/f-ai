CREATE TABLE workspace_content_preferences (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  brands text[] NOT NULL DEFAULT '{}',
  auto_reply_threshold numeric(4,3) NOT NULL DEFAULT 0.850 CHECK (auto_reply_threshold BETWEEN 0 AND 1)
);

CREATE TABLE copy_keywords (
  workspace_id uuid NOT NULL,
  category_id uuid NOT NULL,
  word text NOT NULL,
  kind text NOT NULL,
  volume integer NOT NULL,
  PRIMARY KEY (workspace_id, category_id, word),
  FOREIGN KEY (workspace_id, category_id) REFERENCES studio_categories(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE copy_campaigns (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  product_id uuid NOT NULL,
  platform text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL CHECK (status IN ('complete','partial')),
  concerns jsonb NOT NULL,
  generation text NOT NULL,
  request_key uuid NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, account_id, request_key),
  FOREIGN KEY (workspace_id, account_id) REFERENCES memberships(workspace_id, account_id)
);
CREATE INDEX copy_campaigns_product ON copy_campaigns (workspace_id, product_id, created_at DESC);

CREATE TABLE copy_variants (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  position integer NOT NULL,
  strategy text NOT NULL,
  content text NOT NULL,
  status text NOT NULL CHECK (status IN ('passed','blocked','duplicate','published')),
  review jsonb NOT NULL,
  novelty numeric(5,4) NOT NULL,
  published_at timestamptz,
  UNIQUE (workspace_id, id),
  UNIQUE (campaign_id, position),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES copy_campaigns(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX copy_variants_publication ON copy_variants (workspace_id, published_at DESC) WHERE published_at IS NOT NULL;

CREATE TABLE copy_performance (
  workspace_id uuid NOT NULL,
  variant_id uuid NOT NULL,
  impressions integer NOT NULL,
  clicks integer NOT NULL,
  orders integer NOT NULL,
  rank_position integer,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CHECK (orders >= 0 AND orders <= clicks AND clicks <= impressions),
  PRIMARY KEY (workspace_id, variant_id),
  FOREIGN KEY (workspace_id, variant_id) REFERENCES copy_variants(workspace_id, id) ON DELETE CASCADE
);

ALTER TABLE service_conversations ADD COLUMN routing_mode text NOT NULL DEFAULT 'knowledge' CHECK (routing_mode IN ('knowledge','scenes'));
ALTER TABLE service_conversations ADD COLUMN closed_at timestamptz;
ALTER TABLE service_conversations ADD COLUMN skill_group text;

CREATE TABLE workspace_service_scenes (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  intent text NOT NULL,
  version integer NOT NULL,
  card jsonb NOT NULL,
  PRIMARY KEY (workspace_id, intent)
);

CREATE TABLE service_scene_decisions (
  workspace_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id bigint PRIMARY KEY REFERENCES service_messages(id) ON DELETE CASCADE,
  reply_id bigint REFERENCES service_messages(id) ON DELETE SET NULL,
  scene_id text,
  scene_version integer,
  confidence numeric(4,3) NOT NULL,
  action text NOT NULL CHECK (action IN ('sent','suggested','handoff')),
  reason text NOT NULL,
  light boolean NOT NULL,
  candidates jsonb NOT NULL,
  quality jsonb NOT NULL,
  withdrawn_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, message_id),
  FOREIGN KEY (workspace_id, conversation_id) REFERENCES service_conversations(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX service_scene_session ON service_scene_decisions (workspace_id, conversation_id, scene_id, scene_version);
CREATE INDEX service_scene_reply ON service_scene_decisions (workspace_id, reply_id) WHERE reply_id IS NOT NULL;

CREATE TABLE service_training_samples (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  message_id bigint NOT NULL,
  agent_id uuid,
  scene_id text,
  scene_version integer,
  buyer_text text NOT NULL,
  bot_answer text NOT NULL,
  human_answer text NOT NULL DEFAULT '',
  reason text NOT NULL CHECK (reason IN ('withdraw','edit','qc_fail')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  review_version integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, message_id, reason),
  FOREIGN KEY (workspace_id, message_id) REFERENCES service_scene_decisions(workspace_id, message_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, agent_id) REFERENCES memberships(workspace_id, account_id)
);
CREATE INDEX service_training_scene_agent ON service_training_samples(workspace_id, agent_id, scene_id, scene_version, reason);

CREATE TABLE service_voc_daily (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  product_id uuid NOT NULL,
  day date NOT NULL,
  tag text NOT NULL,
  hits integer NOT NULL CHECK (hits > 0),
  PRIMARY KEY (workspace_id, product_id, day, tag)
);
