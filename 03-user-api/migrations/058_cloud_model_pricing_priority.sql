-- Commercial per-model credit pricing, Strategy A primary/backup failover priority, tier and vendor metadata
ALTER TABLE cloud_model_registry
  ADD COLUMN IF NOT EXISTS credit_cost integer CHECK (credit_cost IS NULL OR (credit_cost >= 0 AND credit_cost <= 1000000)),
  ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 100 CHECK (priority >= 1 AND priority <= 9999),
  ADD COLUMN IF NOT EXISTS tier text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS vendor_note text NOT NULL DEFAULT '';
