ALTER TABLE plugin_settings ADD COLUMN platform_disabled boolean NOT NULL DEFAULT false;
ALTER TABLE plugin_settings ADD COLUMN platform_revision integer NOT NULL DEFAULT 0 CHECK (platform_revision >= 0);
CREATE INDEX memberships_account_state ON memberships(account_id,state);
