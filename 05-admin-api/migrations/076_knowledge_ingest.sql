CREATE TABLE knowledge_ingest_jobs (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  base_id uuid NOT NULL,
  name text NOT NULL,
  byte_count integer NOT NULL CHECK (byte_count BETWEEN 1 AND 33554432),
  sha256 text,
  category text NOT NULL DEFAULT '',
  customer_scope jsonb,
  state text NOT NULL DEFAULT 'uploading'
    CHECK(state IN ('uploading','queued','running','completed','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '1 day',
  lease_id uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  error_code text,
  warnings jsonb NOT NULL DEFAULT '[]',
  documents jsonb NOT NULL DEFAULT '[]',
  UNIQUE (workspace_id,id),
  FOREIGN KEY (workspace_id,base_id) REFERENCES knowledge_bases(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships(workspace_id,account_id) ON DELETE CASCADE
);
CREATE INDEX knowledge_ingest_pending ON knowledge_ingest_jobs(state,created_at,id);
CREATE INDEX knowledge_ingest_owner ON knowledge_ingest_jobs(workspace_id,account_id,base_id);
CREATE INDEX knowledge_ingest_retention ON knowledge_ingest_jobs(expires_at);
CREATE TABLE knowledge_ingest_parts (
  workspace_id uuid NOT NULL,
  job_id uuid NOT NULL,
  part integer NOT NULL CHECK(part BETWEEN 0 AND 63),
  payload text NOT NULL CHECK(length(payload) BETWEEN 4 AND 699052),
  PRIMARY KEY (job_id,part),
  FOREIGN KEY (workspace_id,job_id) REFERENCES knowledge_ingest_jobs(workspace_id,id) ON DELETE CASCADE
);
