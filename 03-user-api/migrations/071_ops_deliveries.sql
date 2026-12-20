CREATE TABLE ops_deliveries (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  shop_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('invite','reply','report')),
  target_id uuid NOT NULL,
  approval_id uuid REFERENCES ops_approvals(id),
  state text NOT NULL DEFAULT 'sending' CHECK (state IN ('sending','unknown','sent','absent')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships(workspace_id,account_id),
  CHECK ((kind='report') = (approval_id IS NOT NULL))
);
CREATE UNIQUE INDEX ops_deliveries_once ON ops_deliveries(workspace_id,kind,target_id) WHERE state<>'absent';
CREATE INDEX ops_deliveries_pending ON ops_deliveries(workspace_id,state,updated_at);
