CREATE TABLE agent_memory_requests (
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  PRIMARY KEY (workspace_id,account_id,request_id),
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships(workspace_id,account_id) ON DELETE CASCADE
);
