ALTER TABLE workspace_library_entries ADD COLUMN created_by uuid;

CREATE TABLE workspace_knowledge_bookmarks (
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  base_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,account_id,base_id),
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships(workspace_id,account_id),
  FOREIGN KEY (workspace_id,base_id) REFERENCES knowledge_bases(workspace_id,id) ON DELETE CASCADE
);

CREATE TABLE workspace_resources (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  parent_id uuid,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('folder','file','link')),
  format text NOT NULL DEFAULT '',
  url text,
  data bytea,
  shared boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id,id),
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships(workspace_id,account_id),
  FOREIGN KEY (workspace_id,parent_id) REFERENCES workspace_resources(workspace_id,id) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((kind='file') = (data IS NOT NULL)),
  CHECK ((kind='link') = (url IS NOT NULL)),
  CHECK (kind<>'folder' OR NOT shared)
);
CREATE INDEX workspace_resources_directory ON workspace_resources(workspace_id,account_id,parent_id,updated_at DESC);

CREATE TABLE workspace_resource_marks (
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  favorite boolean NOT NULL DEFAULT false,
  opened_at timestamptz,
  PRIMARY KEY (workspace_id,account_id,resource_id),
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships(workspace_id,account_id),
  FOREIGN KEY (workspace_id,resource_id) REFERENCES workspace_resources(workspace_id,id) ON DELETE CASCADE
);
