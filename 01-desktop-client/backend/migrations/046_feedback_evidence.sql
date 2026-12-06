ALTER TABLE workspace_feedback
  ADD COLUMN screenshots jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN diagnostic_report jsonb;
