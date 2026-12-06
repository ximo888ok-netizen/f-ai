ALTER TABLE schedules
  ADD COLUMN title text,
  ADD COLUMN recurrence jsonb,
  ADD COLUMN valid_until timestamptz,
  ADD COLUMN cycle_anchor timestamptz,
  ADD COLUMN paused boolean NOT NULL DEFAULT false,
  ADD COLUMN deleted_at timestamptz,
  ADD COLUMN last_task_id uuid REFERENCES tasks(id),
  ADD COLUMN revision integer NOT NULL DEFAULT 1;

ALTER TABLE tasks
  ADD COLUMN record_title text,
  ADD COLUMN record_pinned boolean NOT NULL DEFAULT false,
  ADD COLUMN record_archived_at timestamptz,
  ADD COLUMN record_deleted_at timestamptz,
  ADD COLUMN record_group_set boolean NOT NULL DEFAULT false,
  ADD COLUMN record_project_id uuid REFERENCES projects(id);

ALTER TABLE projects ADD COLUMN updated_at timestamptz;
UPDATE projects SET updated_at=created_at;
ALTER TABLE projects ALTER COLUMN updated_at SET DEFAULT now(), ALTER COLUMN updated_at SET NOT NULL;

CREATE INDEX tasks_record_list ON tasks(workspace_id, account_id, record_pinned DESC, created_at DESC, id)
  WHERE record_deleted_at IS NULL AND record_archived_at IS NULL;
