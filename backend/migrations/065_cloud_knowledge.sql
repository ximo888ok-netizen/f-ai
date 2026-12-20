ALTER TABLE documents
 ADD COLUMN revision integer NOT NULL DEFAULT 1,
 ADD COLUMN publication text NOT NULL DEFAULT 'published' CHECK(publication IN ('draft','pending','published','archived')),
 ADD COLUMN expires_at timestamptz,
 ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN updated_by uuid,
 ADD COLUMN last_author uuid,
 ADD COLUMN reviewed_by uuid;
CREATE TABLE knowledge_versions (
 workspace_id uuid NOT NULL,
 document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
 revision integer NOT NULL,
 snapshot jsonb NOT NULL,
 PRIMARY KEY (workspace_id,document_id,revision)
);
CREATE TABLE knowledge_statistics (
 workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE,
 day date NOT NULL DEFAULT CURRENT_DATE,
 queries bigint NOT NULL DEFAULT 0,
 misses bigint NOT NULL DEFAULT 0,
 conflicts bigint NOT NULL DEFAULT 0,
 PRIMARY KEY (workspace_id,day)
);
CREATE INDEX knowledge_current_docs ON documents(workspace_id,base_id,publication,expires_at);
CREATE INDEX knowledge_scoped_docs ON documents(workspace_id,(customer_scope->>'productId'))
