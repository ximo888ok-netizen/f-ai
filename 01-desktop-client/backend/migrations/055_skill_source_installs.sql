CREATE TABLE workspace_skill_source_installs (
  workspace_id uuid NOT NULL,
  source_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  installed_revision integer NOT NULL,
  PRIMARY KEY (workspace_id, entry_id),
  FOREIGN KEY (workspace_id, source_id) REFERENCES workspace_skill_markets(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, entry_id) REFERENCES workspace_library_entries(workspace_id,id) ON DELETE CASCADE
);
