// Authorization still belongs to the owning route. This predicate additionally
// requires current retention protection, independently of scheduled maintenance.
export function liveMediaUsageSql(logicalId) {
  return `(EXISTS(SELECT 1 FROM media_references live WHERE live.asset_id=${logicalId}
    AND live.retired_at IS NULL AND (live.expires_at IS NULL OR live.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)))
    OR EXISTS(SELECT 1 FROM attachment_upload_generations pending WHERE pending.id=${logicalId}
      AND pending.released_at IS NULL AND pending.fenced_at IS NULL
      AND pending.expires_at>CAST(unixepoch('subsec')*1000 AS INTEGER)))`;
}
