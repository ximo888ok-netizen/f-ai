ALTER TABLE document_chunks ADD COLUMN source jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE INDEX knowledge_sheet_rows ON document_chunks(document_id,ordinal) WHERE source ? 'cells';
CREATE INDEX knowledge_picture_lookup ON document_chunks(document_id) WHERE source ? 'imageHash';

CREATE TABLE knowledge_sources (
  workspace_id uuid NOT NULL,
  base_id uuid NOT NULL,
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('web','feishu','webdav','drive','feed')),
  name text NOT NULL,
  created_by uuid NOT NULL,
  cursor bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,id),
  FOREIGN KEY(workspace_id,base_id) REFERENCES knowledge_bases(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE knowledge_source_items (
  workspace_id uuid NOT NULL, source_id uuid NOT NULL, external_id text NOT NULL,
  document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  version bigint NOT NULL, digest text NOT NULL,
  PRIMARY KEY(workspace_id,source_id,external_id),
  FOREIGN KEY(workspace_id,source_id) REFERENCES knowledge_sources(workspace_id,id) ON DELETE CASCADE
);
CREATE TABLE knowledge_outcomes (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  account_id uuid NOT NULL, id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL, method text NOT NULL, latency_ms integer NOT NULL,
  documents integer NOT NULL, rerank_units integer NOT NULL,
  label text, PRIMARY KEY(workspace_id,id)
);
CREATE INDEX knowledge_outcome_time ON knowledge_outcomes(workspace_id,created_at);
