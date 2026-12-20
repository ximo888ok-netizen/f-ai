-- Only the scope endpoint can delegate access. Never read access grants from shop settings.
ALTER TABLE cs_shops ADD COLUMN knowledge_scope jsonb;
ALTER TABLE cs_conversations ADD COLUMN control_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE cs_messages
  ADD COLUMN goods_ref text NOT NULL DEFAULT '',
  ADD COLUMN sku_ref text NOT NULL DEFAULT '',
  ADD COLUMN answer_source jsonb,
  ADD COLUMN reply_state text CHECK (reply_state IN ('sending','confirmed','unconfirmed','assisted','verified_sent','verified_absent')),
  ADD COLUMN reply_started_at timestamptz,
  ADD COLUMN quality_label text CHECK (quality_label IN ('correct','incorrect','unsafe')),
  ADD COLUMN reviewed_by uuid,
  ADD COLUMN reviewed_at timestamptz;
CREATE INDEX cs_quality_window_idx ON cs_messages(workspace_id,created_at,shop_id);
CREATE INDEX cs_risk_window_idx ON cs_risk_logs(workspace_id,created_at,shop_id);
CREATE INDEX cs_recent_turn_idx ON cs_messages(conversation_id,id DESC);
