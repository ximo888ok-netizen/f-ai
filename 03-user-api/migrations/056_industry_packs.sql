CREATE TABLE industry_packs (
  id uuid PRIMARY KEY,
  workspace_id uuid REFERENCES workspaces(id),
  pack_key text NOT NULL CHECK (pack_key ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  description text NOT NULL DEFAULT '',
  locale text NOT NULL DEFAULT 'zh-CN',
  source text NOT NULL CHECK (source IN ('builtin','workspace','imported')),
  base_pack_id uuid REFERENCES industry_packs(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  base_revision integer,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  definition jsonb NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((source='builtin') = (workspace_id IS NULL))
);
CREATE UNIQUE INDEX industry_packs_builtin_key ON industry_packs(pack_key)
  WHERE workspace_id IS NULL AND archived_at IS NULL;
CREATE UNIQUE INDEX industry_packs_workspace_key ON industry_packs(workspace_id,pack_key)
  WHERE workspace_id IS NOT NULL AND archived_at IS NULL;
CREATE TABLE industry_pack_revisions (
  pack_id uuid NOT NULL REFERENCES industry_packs(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0),
  definition jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(pack_id,revision)
);
ALTER TABLE workspaces ADD COLUMN industry_pack_id uuid REFERENCES industry_packs(id) ON DELETE SET NULL;
ALTER TABLE projects ADD COLUMN industry_pack_id uuid REFERENCES industry_packs(id) ON DELETE SET NULL;
ALTER TABLE project_members ADD COLUMN is_lead boolean NOT NULL DEFAULT false;
