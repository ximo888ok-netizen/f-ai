ALTER TABLE accounts ADD COLUMN preferred_workspace_id uuid REFERENCES workspaces(id) ON DELETE SET NULL;
