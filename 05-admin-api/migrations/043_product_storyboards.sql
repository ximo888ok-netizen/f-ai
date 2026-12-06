CREATE TABLE product_video_storyboards (
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  id uuid NOT NULL,
  title text NOT NULL,
  storyboard jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  delivery jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, account_id, id),
  FOREIGN KEY (workspace_id, account_id) REFERENCES memberships(workspace_id, account_id)
);
CREATE INDEX product_video_storyboards_browse ON product_video_storyboards (workspace_id, account_id, updated_at DESC, id);

ALTER TABLE assets ADD COLUMN storyboard_source_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];
ALTER TABLE asset_cloud_copies ADD COLUMN storyboard_source_ids uuid[] NOT NULL DEFAULT '{}'::uuid[];
