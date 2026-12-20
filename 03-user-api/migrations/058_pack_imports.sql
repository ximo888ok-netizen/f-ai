CREATE TABLE industry_pack_imports (
  workspace_id uuid NOT NULL REFERENCES workspaces(id),
  id uuid NOT NULL,
  pack_id uuid REFERENCES industry_packs(id) ON DELETE SET NULL,
  file_name text NOT NULL,
  sha256 text NOT NULL CHECK (length(sha256)=64),
  accepted boolean NOT NULL,
  errors jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id)
);
CREATE INDEX industry_pack_import_history ON industry_pack_imports(workspace_id,created_at DESC);
