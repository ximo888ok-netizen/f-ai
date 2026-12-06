// Product-video deliveries retain the transitive source IDs of their original revision.
// Direct downloads must still respect a later withdrawal, deletion or consent expiry.
export function storyboardSourcesAvailable(alias) {
  return `(cardinality(${alias}.storyboard_source_ids)=0 OR NOT EXISTS (
    SELECT 1 FROM unnest(${alias}.storyboard_source_ids) AS source_id(id)
    LEFT JOIN assets source_asset ON source_asset.id=source_id.id
      AND source_asset.workspace_id=${alias}.workspace_id AND source_asset.account_id=${alias}.account_id
    WHERE source_asset.id IS NULL OR source_asset.rights_restricted OR source_asset.consent_expires_at<=clock_timestamp()
  ))`;
}
