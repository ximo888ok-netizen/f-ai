ALTER TABLE workspace_feedback
  ADD COLUMN shared_with_merchant boolean NOT NULL DEFAULT false,
  ADD COLUMN merchant_reply text,
  ADD COLUMN replied_at timestamptz,
  ADD CONSTRAINT workspace_feedback_response CHECK (
    (merchant_reply IS NULL AND replied_at IS NULL)
    OR (shared_with_merchant AND merchant_reply IS NOT NULL AND replied_at IS NOT NULL)
  );
CREATE INDEX workspace_feedback_shared ON workspace_feedback(workspace_id,created_at DESC,id,account_id)
  WHERE shared_with_merchant;
