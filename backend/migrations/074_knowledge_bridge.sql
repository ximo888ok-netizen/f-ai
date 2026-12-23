-- A customer-facing publication can be narrower than the workspace product.
-- Shop UUIDs remain attached even after unlinking, never become global.
ALTER TABLE documents
  ADD COLUMN bridge_shop_id uuid,
  ADD COLUMN bridge_goods_id text NOT NULL DEFAULT '',
  ADD COLUMN bridge_sku_id text NOT NULL DEFAULT '';

-- Pending material and time-sensitive snapshots are never local answer candidates.
-- A document is the sole publishable copy. Removing it removes the intake record.
ALTER TABLE cs_knowledge
  ADD COLUMN bridge_source text CHECK (bridge_source IN ('listing','learned','catalog')),
  ADD COLUMN bridge_key text,
  ADD COLUMN bridge_document_id uuid REFERENCES documents(id) ON DELETE CASCADE,
  ADD CONSTRAINT cs_bridge_disabled CHECK (bridge_source IS NULL OR NOT enabled),
  ADD UNIQUE(workspace_id,bridge_key);
CREATE INDEX cs_bridge_document_idx ON cs_knowledge(bridge_document_id);
CREATE INDEX cs_snapshot_by_shop ON cs_knowledge(workspace_id,shop_id,goods_id)
  WHERE bridge_source='catalog';
ALTER TABLE ops_reviews ADD COLUMN knowledge_sources jsonb NOT NULL DEFAULT '[]'::jsonb;
