CREATE TABLE agent_conversations (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  title text NOT NULL DEFAULT '',
  knowledge_base_id uuid,
  summary text NOT NULL DEFAULT '',
  summary_through integer NOT NULL DEFAULT 0 CHECK (summary_through BETWEEN 0 AND 1000),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id, account_id) REFERENCES memberships(workspace_id, account_id),
  FOREIGN KEY (workspace_id, knowledge_base_id) REFERENCES knowledge_bases(workspace_id, id)
    ON DELETE SET NULL (knowledge_base_id)
);

CREATE INDEX agent_conversations_recent ON agent_conversations (workspace_id, account_id, updated_at DESC, id);

CREATE TABLE agent_messages (
  conversation_id uuid NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  sequence integer NOT NULL CHECK (sequence BETWEEN 1 AND 1000),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, sequence),
  UNIQUE (conversation_id, request_id)
);
