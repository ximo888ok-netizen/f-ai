CREATE TABLE merchant_models (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  id text NOT NULL CHECK (id ~ '^[a-z][a-z0-9_-]{0,63}$'),
  name text NOT NULL,
  protocol text NOT NULL,
  model text NOT NULL,
  base_url text NOT NULL,
  stream_text boolean NOT NULL,
  check_models boolean NOT NULL,
  sealed_key text NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
