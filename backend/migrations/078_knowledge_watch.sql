ALTER TABLE knowledge_sources
  ADD COLUMN watch jsonb,
  ADD COLUMN poll_at timestamptz,
  ADD COLUMN sync_error text;
CREATE INDEX knowledge_due_sources ON knowledge_sources(poll_at) WHERE watch IS NOT NULL;
ALTER TABLE knowledge_outcomes ADD COLUMN topic text;
