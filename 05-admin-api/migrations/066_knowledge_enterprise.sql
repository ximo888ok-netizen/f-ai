ALTER TABLE knowledge_bases ADD COLUMN review_required boolean NOT NULL DEFAULT false;
CREATE TABLE knowledge_passages (
 workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 document_id uuid NOT NULL,
 ordinal integer NOT NULL,
 revision integer NOT NULL,
 part integer NOT NULL,
 engine text NOT NULL,
 embedding real[] NOT NULL CHECK(array_ndims(embedding)=1 AND cardinality(embedding)=512),
 PRIMARY KEY(document_id,ordinal,part),
 FOREIGN KEY(document_id,ordinal) REFERENCES document_chunks(document_id,ordinal) ON DELETE CASCADE
);
ALTER TABLE knowledge_passages ALTER COLUMN embedding SET STORAGE PLAIN;
CREATE INDEX kb_vector_workspace ON knowledge_passages(workspace_id,engine,document_id,revision);
CREATE TABLE knowledge_acceptance_cases (
 id uuid PRIMARY KEY,
 workspace_id uuid NOT NULL,
 base_id uuid NOT NULL,
 question text NOT NULL CHECK(length(question) BETWEEN 1 AND 160),
 expectation text NOT NULL CHECK(expectation IN ('match','empty','conflict')),
 document_id uuid,
 product_id uuid,
 created_by uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(workspace_id,base_id) REFERENCES knowledge_bases(workspace_id,id) ON DELETE CASCADE,
 UNIQUE (workspace_id,base_id,question,product_id)
);
CREATE UNIQUE INDEX knowledge_acceptance_common ON knowledge_acceptance_cases(workspace_id,base_id,question) WHERE product_id IS NULL;
CREATE INDEX kb_case_scope ON knowledge_acceptance_cases(workspace_id,base_id,created_at);
