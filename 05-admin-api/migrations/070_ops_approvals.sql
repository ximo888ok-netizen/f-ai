CREATE TABLE ops_approvals (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  requested_by uuid NOT NULL,
  reviewed_by uuid,
  action text NOT NULL,
  payload jsonb NOT NULL,
  fingerprint text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN
    ('pending','rejected','approved','running','unknown','succeeded','partial','failed','expired','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes',
  updated_at timestamptz NOT NULL DEFAULT now(),
  outcome jsonb,
  FOREIGN KEY (workspace_id,requested_by) REFERENCES memberships(workspace_id,account_id),
  FOREIGN KEY (workspace_id,reviewed_by) REFERENCES memberships(workspace_id,account_id)
);
CREATE UNIQUE INDEX ops_approval_flight ON ops_approvals(workspace_id,fingerprint)
  WHERE state IN ('pending','approved','running','unknown');
CREATE INDEX ops_approval_inbox ON ops_approvals(workspace_id,updated_at DESC,id);
CREATE INDEX ops_approval_stale ON ops_approvals(workspace_id,state,updated_at);
CREATE INDEX cs_delivery_alert ON cs_messages(workspace_id,reply_started_at) WHERE reply_state IN ('sending','unconfirmed');
