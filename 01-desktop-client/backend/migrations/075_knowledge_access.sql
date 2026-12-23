ALTER TABLE documents
  ADD COLUMN classification text NOT NULL DEFAULT 'public' CHECK(classification IN ('public','internal','confidential')),
  ADD COLUMN access_principals text[],
  ADD COLUMN source_principals text[],
  ADD COLUMN access_revision integer NOT NULL DEFAULT 1,
  ADD COLUMN personal_submission boolean NOT NULL DEFAULT false;

CREATE TABLE knowledge_identities (
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  principals text[] NOT NULL DEFAULT '{}',
  confidential boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id,account_id),
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships(workspace_id,account_id) ON DELETE CASCADE
);

CREATE TABLE knowledge_submissions (
  workspace_id uuid NOT NULL,
  base_id uuid NOT NULL,
  account_id uuid NOT NULL,
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id,account_id,request_id),
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships(workspace_id,account_id),
  FOREIGN KEY (workspace_id,base_id) REFERENCES knowledge_bases(workspace_id,id) ON DELETE CASCADE,
  UNIQUE (workspace_id,base_id,account_id,fingerprint)
);
