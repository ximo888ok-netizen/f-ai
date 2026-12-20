-- The same physical shop can be connected with multiple account roles.
-- Preserve existing rows and disallow a second external delivery across roles.
ALTER TABLE ops_deliveries ADD COLUMN recipient_hash text;
CREATE UNIQUE INDEX ops_deliveries_recipient ON ops_deliveries(workspace_id,kind,recipient_hash)
  WHERE state <> 'absent' AND recipient_hash IS NOT NULL;
CREATE INDEX ops_approval_recent ON ops_approvals(workspace_id,state,updated_at DESC);
CREATE INDEX cs_auto_unresolved ON cs_messages(conversation_id) WHERE reply_state IN ('sending','unconfirmed');
