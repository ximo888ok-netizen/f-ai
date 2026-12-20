-- Multi-vendor API Package Pool (Packages A / B / C / D) & Model-to-Package Binding
CREATE TABLE IF NOT EXISTS cloud_api_packages (
  id text PRIMARY KEY,
  name text NOT NULL,
  base_url text NOT NULL,
  api_key_cipher text,
  key_hint text NOT NULL DEFAULT '',
  priority integer NOT NULL DEFAULT 10 CHECK (priority >= 1 AND priority <= 9999),
  enabled boolean NOT NULL DEFAULT true,
  note text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE cloud_model_registry
  ADD COLUMN IF NOT EXISTS package_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
