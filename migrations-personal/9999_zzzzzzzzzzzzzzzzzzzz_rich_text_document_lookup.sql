-- Support exact owner-scoped description reuse without scanning historical documents.
-- Non-unique: historical duplicates are valid immutable revision targets.
CREATE INDEX IF NOT EXISTS idx_rich_text_documents_owner_content
ON rich_text_documents(owner_id, content_json);
