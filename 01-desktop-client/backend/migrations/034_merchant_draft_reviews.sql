CREATE TABLE merchant_draft_reviews (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL,
  draft_id uuid NOT NULL REFERENCES listing_drafts(id),
  revision integer NOT NULL CHECK (revision >= 1),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  submitted_by uuid NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'returned')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  reason text CHECK (length(reason) BETWEEN 1 AND 1000),
  FOREIGN KEY (workspace_id, submitted_by) REFERENCES memberships(workspace_id, account_id),
  FOREIGN KEY (workspace_id, reviewed_by) REFERENCES memberships(workspace_id, account_id),
  UNIQUE (draft_id, revision),
  CHECK ((status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL AND reason IS NULL)
    OR (status <> 'pending' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK (status <> 'returned' OR reason IS NOT NULL)
);

CREATE INDEX merchant_draft_reviews_workspace ON merchant_draft_reviews (workspace_id, submitted_at DESC, id DESC);
