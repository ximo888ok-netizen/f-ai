ALTER TABLE accounts DROP CONSTRAINT accounts_verified_identity;

ALTER TABLE accounts ADD CONSTRAINT accounts_verified_identity CHECK (
  (phone IS NULL AND phone_verified_at IS NULL AND email_verified_at IS NULL)
  OR
  (username IS NOT NULL AND phone IS NOT NULL AND phone_verified_at IS NOT NULL AND email_verified_at IS NOT NULL)
);

ALTER TABLE auth_contact_codes
  ADD COLUMN purpose text NOT NULL DEFAULT 'signup' CHECK (purpose IN ('signup', 'recovery'));
