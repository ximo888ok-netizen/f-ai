-- Keep unresolved attempts out of the buyer transcript and the training examples.
CREATE TABLE cs_manual_deliveries (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES cs_shops(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES cs_conversations(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL,
  turn_id bigint NOT NULL,
  key_hash text,
  fingerprint text NOT NULL,
  pending_body jsonb,
  state text NOT NULL CHECK (state IN ('sending','unconfirmed','confirmed','verified_sent','verified_absent')),
  message_id bigint,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,key_hash)
);
CREATE UNIQUE INDEX cs_manual_one_active ON cs_manual_deliveries(workspace_id,conversation_id)
  WHERE state IN ('sending','unconfirmed');
CREATE INDEX cs_manual_recent ON cs_manual_deliveries(workspace_id,conversation_id,turn_id,fingerprint,updated_at DESC);
CREATE INDEX cs_manual_alert ON cs_manual_deliveries(workspace_id,started_at)
  WHERE state IN ('sending','unconfirmed');
