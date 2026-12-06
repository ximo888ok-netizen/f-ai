CREATE TABLE IF NOT EXISTS workspace_model_configs (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id text NOT NULL,
  protocol text NOT NULL,
  model text NOT NULL,
  base_url text NOT NULL,
  api_key_cipher text,
  key_hint text NOT NULL DEFAULT '',
  stream_text boolean NOT NULL DEFAULT false,
  api_key_header text,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, id)
);
