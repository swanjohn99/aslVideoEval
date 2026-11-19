// Migration 0102 may have run while protocol 1 was still accepting uploads.
// Adopt those intervening submissions without changing their IDs or feedback.
export const lifecycleBackfillSql = `
INSERT OR IGNORE INTO submission_intents
  (id,assignment_id,student_id,client_request_id,selected_asset_id,source,status,submitted_at,created_at,updated_at)
SELECT id,assignment_id,participant_id,'legacy:'||id,asset_id,'legacy','ready',created_at,created_at,created_at
FROM submissions;
INSERT OR IGNORE INTO review_publications
  (id,review_kind,review_id,client_request_id,source_asset_id,review_edit_revision,
   frozen_snapshot_json,status,created_at,updated_at,published_at)
SELECT 'legacy:submission:'||s.id,'submission',s.id,'legacy:'||s.id,s.asset_id,s.review_edit_revision,
  s.review_json,'published',s.created_at,COALESCE(s.published_at,s.created_at),COALESCE(s.published_at,s.created_at)
FROM submissions s WHERE s.published=1 AND NOT EXISTS
  (SELECT 1 FROM review_publications p WHERE p.review_kind='submission' AND p.review_id=s.id AND p.status='published');
INSERT OR IGNORE INTO review_publications
  (id,review_kind,review_id,client_request_id,source_asset_id,review_edit_revision,
   frozen_snapshot_json,status,created_at,updated_at,published_at)
SELECT 'legacy:inbox:'||s.id,'inbox',s.id,'legacy:'||s.id,s.asset_id,s.review_edit_revision,
  s.review_json,'published',s.created_at,COALESCE(s.published_at,s.created_at),COALESCE(s.published_at,s.created_at)
FROM assignment_inbox_reviews s WHERE s.published=1 AND NOT EXISTS
  (SELECT 1 FROM review_publications p WHERE p.review_kind='inbox' AND p.review_id=s.id AND p.status='published');
`;
