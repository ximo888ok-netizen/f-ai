ALTER TABLE merchant_models
  ADD COLUMN credential_revision integer NOT NULL DEFAULT 1 CHECK (credential_revision > 0),
  ADD COLUMN credentials_updated_at timestamptz;

-- The original registration date was never recorded. Preserve unknown dates on legacy rows.
ALTER TABLE merchant_models ALTER COLUMN credentials_updated_at SET DEFAULT now();

CREATE INDEX tasks_in_flight_model_dependencies ON tasks(workspace_id, provider_id)
  WHERE state IN ('queued','running');
