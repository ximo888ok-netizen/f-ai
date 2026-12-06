CREATE TABLE workspace_skill_markets (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK(kind IN ('zip','folder')),
  definitions jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,id)
);
CREATE UNIQUE INDEX workspace_skill_market_names ON workspace_skill_markets(workspace_id,lower(name));
