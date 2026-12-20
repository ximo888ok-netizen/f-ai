CREATE TABLE product_video_batches (
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  id uuid NOT NULL,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, account_id, id),
  UNIQUE (workspace_id, account_id, idempotency_key),
  FOREIGN KEY (workspace_id, account_id) REFERENCES memberships(workspace_id, account_id)
);

CREATE INDEX product_video_batches_recent ON product_video_batches (workspace_id, account_id, created_at DESC, id);

CREATE TABLE product_video_batch_items (
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 12),
  storyboard_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  product_id uuid,
  sku text,
  review_hash text NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','succeeded','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  lease_id uuid,
  lease_until timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  error_code text,
  outputs jsonb,
  PRIMARY KEY (workspace_id, account_id, batch_id, position),
  FOREIGN KEY (workspace_id, account_id, batch_id) REFERENCES product_video_batches(workspace_id, account_id, id),
  FOREIGN KEY (workspace_id, account_id, storyboard_id) REFERENCES product_video_storyboards(workspace_id, account_id, id),
  CHECK ((product_id IS NULL) = (sku IS NULL)),
  CHECK ((state='running') = (lease_id IS NOT NULL) AND (state='running') = (lease_until IS NOT NULL)),
  CHECK ((state='succeeded') = (outputs IS NOT NULL))
);

CREATE UNIQUE INDEX product_video_batch_active ON product_video_batch_items (workspace_id, account_id, storyboard_id, revision)
  WHERE state IN ('queued','running');
CREATE INDEX product_video_batch_due ON product_video_batch_items (available_at, batch_id, position) WHERE state='queued';
CREATE INDEX product_video_batch_stale ON product_video_batch_items (lease_until) WHERE state='running';
