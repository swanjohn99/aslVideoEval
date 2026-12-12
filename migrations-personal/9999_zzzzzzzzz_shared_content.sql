-- Reset-only schema. This assertion is the first statement and changes no schema.
-- Never apply to the previous deployment's populated database.
INSERT INTO rate_limits(scope,subject,window_start,count)
SELECT json('shared content requires an empty database'), '', 0, 0
WHERE EXISTS(SELECT 1 FROM users)
 OR EXISTS(SELECT 1 FROM classes) OR EXISTS(SELECT 1 FROM units)
 OR EXISTS(SELECT 1 FROM assignments) OR EXISTS(SELECT 1 FROM unit_lessons)
 OR EXISTS(SELECT 1 FROM teaching_library_entries) OR EXISTS(SELECT 1 FROM unit_library_entries)
 OR EXISTS(SELECT 1 FROM quiz_questions) OR EXISTS(SELECT 1 FROM quiz_answers)
 OR EXISTS(SELECT 1 FROM submissions) OR EXISTS(SELECT 1 FROM assets)
 OR EXISTS(SELECT 1 FROM rich_text_attachments)
 OR EXISTS(SELECT 1 FROM unit_library_items) OR EXISTS(SELECT 1 FROM unit_lesson_comments)
 OR EXISTS(SELECT 1 FROM unit_feedback_videos) OR EXISTS(SELECT 1 FROM unit_feedback_comments)
 OR EXISTS(SELECT 1 FROM assignment_inbox_reviews) OR EXISTS(SELECT 1 FROM evaluation_attempts)
 OR EXISTS(SELECT 1 FROM workspace_states);

-- Remove dependent empty tables before parents; do not defer cascading deletes.
DROP TRIGGER unit_library_child_delete;
DROP TABLE unit_library_items;
DROP TABLE quiz_answers;
DROP TABLE quiz_questions;
DROP TABLE teaching_library_entries;

CREATE UNIQUE INDEX assets_id_owner ON assets(id,owner_id);
CREATE TABLE rich_text_documents (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES users(id),
 content_json TEXT NOT NULL CHECK(json_valid(content_json) AND json_type(content_json) IN ('array','object')),
 created_at INTEGER NOT NULL,
 UNIQUE(id,owner_id)
);
-- JSON nodes retain attachment IDs verbatim. Validate references without copying nodes.
CREATE TRIGGER rich_text_document_attachments BEFORE INSERT ON rich_text_documents BEGIN
 SELECT RAISE(ABORT,'Attachment must belong to document owner')
 WHERE EXISTS(SELECT 1 FROM json_tree(NEW.content_json) j
 WHERE j.type='object' AND json_extract(j.value,'$.type')='attachment' AND NOT EXISTS(
 SELECT 1 FROM rich_text_attachments a WHERE a.id=json_extract(j.value,'$.id') AND a.owner_id=NEW.owner_id));
END;
CREATE TABLE quiz_sets (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES users(id),
 created_at INTEGER NOT NULL,
 UNIQUE(id,owner_id)
);
CREATE TABLE quiz_questions (
 id TEXT PRIMARY KEY,
 quiz_set_id TEXT NOT NULL REFERENCES quiz_sets(id),
 at_seconds REAL NOT NULL CHECK(at_seconds>=0),
 question_type TEXT NOT NULL CHECK(question_type IN ('multiple_choice','open_ended')),
 prompt TEXT NOT NULL,
 options_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(options_json) AND json_type(options_json)='array'),
 correct_option INTEGER,
 position INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL,
 UNIQUE(quiz_set_id,position)
);
CREATE INDEX quiz_questions_set_time ON quiz_questions(quiz_set_id,at_seconds,position,id);
CREATE TABLE authored_revisions (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES users(id),
 title TEXT NOT NULL,
 rich_text_document_id TEXT NOT NULL,
 video_asset_id TEXT,
 assignment_settings_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(assignment_settings_json) AND json_type(assignment_settings_json)='object'),
 quiz_set_id TEXT,
 created_at INTEGER NOT NULL,
 UNIQUE(id,owner_id),
 FOREIGN KEY(rich_text_document_id,owner_id) REFERENCES rich_text_documents(id,owner_id),
 FOREIGN KEY(video_asset_id,owner_id) REFERENCES assets(id,owner_id),
 FOREIGN KEY(quiz_set_id,owner_id) REFERENCES quiz_sets(id,owner_id)
);
CREATE TABLE teaching_library_entries (
 id TEXT PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES users(id),
 library_type TEXT NOT NULL CHECK(library_type IN ('unit','assignment')),
 tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json) AND json_type(tags_json)='array'),
 favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
 readiness TEXT NOT NULL DEFAULT 'ready' CHECK(readiness IN ('ready','pending','needs_attention')),
 current_revision_id TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 FOREIGN KEY(current_revision_id,owner_id) REFERENCES authored_revisions(id,owner_id)
);
CREATE INDEX teaching_library_owner_type ON teaching_library_entries(owner_id,library_type,updated_at DESC);
CREATE TABLE unit_library_items (
 id TEXT PRIMARY KEY,
 unit_entry_id TEXT NOT NULL REFERENCES unit_library_entries(id) ON DELETE CASCADE,
 child_entry_id TEXT NOT NULL REFERENCES teaching_library_entries(id) ON DELETE CASCADE,
 position INTEGER NOT NULL,
 UNIQUE(unit_entry_id,position)
);
CREATE INDEX unit_library_items_child ON unit_library_items(child_entry_id);
CREATE TRIGGER unit_library_item_owner BEFORE INSERT ON unit_library_items BEGIN
 SELECT RAISE(ABORT,'Library composition owners differ') WHERE
 (SELECT owner_id FROM unit_library_entries WHERE id=NEW.unit_entry_id) !=
 (SELECT owner_id FROM teaching_library_entries WHERE id=NEW.child_entry_id);
END;

-- Legacy content columns remain compatibility defaults until resolver rollout.
ALTER TABLE assignments ADD COLUMN library_id TEXT REFERENCES teaching_library_entries(id);
ALTER TABLE assignments ADD COLUMN pinned_revision_id TEXT REFERENCES authored_revisions(id);
CREATE TRIGGER assignments_content_insert BEFORE INSERT ON assignments BEGIN
 SELECT RAISE(ABORT,'Placement must be live or pinned') WHERE NEW.library_id IS NOT NULL AND NEW.pinned_revision_id IS NOT NULL;
 SELECT RAISE(ABORT,'Placement content owner differs') WHERE
 COALESCE((SELECT owner_id FROM teaching_library_entries WHERE id=NEW.library_id),
 (SELECT owner_id FROM authored_revisions WHERE id=NEW.pinned_revision_id)) !=
 (SELECT c.owner_id FROM classes c JOIN units u ON u.class_id=c.id WHERE u.id=NEW.unit_id);
END;
CREATE TRIGGER assignments_content_update BEFORE UPDATE ON assignments BEGIN
 SELECT RAISE(ABORT,'Placement must be live or pinned') WHERE NEW.library_id IS NOT NULL AND NEW.pinned_revision_id IS NOT NULL;
 SELECT RAISE(ABORT,'Placement content owner differs') WHERE
 COALESCE((SELECT owner_id FROM teaching_library_entries WHERE id=NEW.library_id),
 (SELECT owner_id FROM authored_revisions WHERE id=NEW.pinned_revision_id)) !=
 (SELECT c.owner_id FROM classes c JOIN units u ON u.class_id=c.id WHERE u.id=NEW.unit_id);
END;

-- Legacy content columns remain compatibility defaults until resolver rollout.
ALTER TABLE unit_lessons ADD COLUMN library_id TEXT REFERENCES teaching_library_entries(id);
ALTER TABLE unit_lessons ADD COLUMN pinned_revision_id TEXT REFERENCES authored_revisions(id);
CREATE TRIGGER unit_lessons_content_insert BEFORE INSERT ON unit_lessons BEGIN
 SELECT RAISE(ABORT,'Placement must be live or pinned') WHERE NEW.library_id IS NOT NULL AND NEW.pinned_revision_id IS NOT NULL;
 SELECT RAISE(ABORT,'Placement content owner differs') WHERE
 COALESCE((SELECT owner_id FROM teaching_library_entries WHERE id=NEW.library_id),
 (SELECT owner_id FROM authored_revisions WHERE id=NEW.pinned_revision_id)) !=
 (SELECT c.owner_id FROM classes c JOIN units u ON u.class_id=c.id WHERE u.id=NEW.unit_id);
END;
CREATE TRIGGER unit_lessons_content_update BEFORE UPDATE ON unit_lessons BEGIN
 SELECT RAISE(ABORT,'Placement must be live or pinned') WHERE NEW.library_id IS NOT NULL AND NEW.pinned_revision_id IS NOT NULL;
 SELECT RAISE(ABORT,'Placement content owner differs') WHERE
 COALESCE((SELECT owner_id FROM teaching_library_entries WHERE id=NEW.library_id),
 (SELECT owner_id FROM authored_revisions WHERE id=NEW.pinned_revision_id)) !=
 (SELECT c.owner_id FROM classes c JOIN units u ON u.class_id=c.id WHERE u.id=NEW.unit_id);
END;

CREATE TABLE quiz_answers (
 assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
 question_id TEXT NOT NULL REFERENCES quiz_questions(id),
 participant_id TEXT NOT NULL REFERENCES users(id),
 answer TEXT NOT NULL,
 answered_at INTEGER NOT NULL,
 PRIMARY KEY(assignment_id,question_id,participant_id)
);
CREATE INDEX quiz_answers_participant ON quiz_answers(participant_id,assignment_id,question_id);
-- Once referenced by a revision, a quiz set is sealed against additional questions.
CREATE TRIGGER quiz_questions_sealed BEFORE INSERT ON quiz_questions BEGIN
 SELECT RAISE(ABORT,'Quiz set is sealed') WHERE EXISTS(SELECT 1 FROM authored_revisions WHERE quiz_set_id=NEW.quiz_set_id);
END;
CREATE TRIGGER rich_text_documents_immutable_update BEFORE UPDATE ON rich_text_documents BEGIN SELECT RAISE(ABORT,'Authored content is immutable'); END;
CREATE TRIGGER rich_text_documents_immutable_delete BEFORE DELETE ON rich_text_documents BEGIN SELECT RAISE(ABORT,'Authored content is immutable'); END;
CREATE TRIGGER quiz_sets_immutable_update BEFORE UPDATE ON quiz_sets BEGIN SELECT RAISE(ABORT,'Authored content is immutable'); END;
CREATE TRIGGER quiz_sets_immutable_delete BEFORE DELETE ON quiz_sets BEGIN SELECT RAISE(ABORT,'Authored content is immutable'); END;
CREATE TRIGGER quiz_questions_immutable_update BEFORE UPDATE ON quiz_questions BEGIN SELECT RAISE(ABORT,'Authored content is immutable'); END;
CREATE TRIGGER quiz_questions_immutable_delete BEFORE DELETE ON quiz_questions BEGIN SELECT RAISE(ABORT,'Authored content is immutable'); END;
CREATE TRIGGER authored_revisions_immutable_update BEFORE UPDATE ON authored_revisions BEGIN SELECT RAISE(ABORT,'Authored content is immutable'); END;
CREATE TRIGGER authored_revisions_immutable_delete BEFORE DELETE ON authored_revisions BEGIN SELECT RAISE(ABORT,'Authored content is immutable'); END;

CREATE TRIGGER teaching_library_owner_immutable BEFORE UPDATE OF owner_id ON teaching_library_entries
WHEN NEW.owner_id != OLD.owner_id BEGIN SELECT RAISE(ABORT,'Library owner is immutable'); END;
CREATE TRIGGER unit_library_owner_immutable BEFORE UPDATE OF owner_id ON unit_library_entries
WHEN NEW.owner_id != OLD.owner_id BEGIN SELECT RAISE(ABORT,'Library owner is immutable'); END;
CREATE TRIGGER unit_library_item_update BEFORE UPDATE ON unit_library_items BEGIN
 SELECT RAISE(ABORT,'Library composition owners differ') WHERE
 (SELECT owner_id FROM unit_library_entries WHERE id=NEW.unit_entry_id) !=
 (SELECT owner_id FROM teaching_library_entries WHERE id=NEW.child_entry_id);
END;
CREATE TRIGGER unit_library_child_delete BEFORE DELETE ON teaching_library_entries BEGIN
 UPDATE unit_library_entries SET revision=revision+1,updated_at=CAST(strftime('%s','now') AS INTEGER)*1000
 WHERE id IN (SELECT unit_entry_id FROM unit_library_items WHERE child_entry_id=OLD.id);
 DELETE FROM unit_library_items WHERE child_entry_id=OLD.id;
END;
CREATE INDEX assignments_library ON assignments(library_id);
CREATE INDEX assignments_revision ON assignments(pinned_revision_id);
CREATE INDEX unit_lessons_library ON unit_lessons(library_id);
CREATE INDEX unit_lessons_revision ON unit_lessons(pinned_revision_id);
PRAGMA foreign_key_check;
-- Make violations fail the migration even if the runner ignores PRAGMA output.
INSERT INTO rate_limits(scope,subject,window_start,count)
SELECT json('shared content foreign key check failed'), '', 0, 0
WHERE EXISTS(SELECT 1 FROM pragma_foreign_key_check);

ALTER TABLE assignments ADD COLUMN reuse_library_id TEXT;
ALTER TABLE assignments ADD COLUMN reuse_library_type TEXT NOT NULL DEFAULT 'assignment' CHECK(reuse_library_type IN ('assignment','unit'));
ALTER TABLE unit_lessons ADD COLUMN reuse_library_id TEXT;
-- Effective authored reads. Common content is shared across destination types.
CREATE VIEW effective_library_entries AS
SELECT l.*,r.title,r.video_asset_id AS asset_id,d.content_json AS description_json,
 json_set(r.assignment_settings_json,'$.questions',json(COALESCE((SELECT json_group_array(json_object(
 'id',q.id,'at_seconds',q.at_seconds,'question_type',q.question_type,'prompt',q.prompt,
 'options',json(q.options_json),'correct_option',q.correct_option)) FROM
 (SELECT * FROM quiz_questions WHERE quiz_set_id=r.quiz_set_id ORDER BY position,id) q),'[]'))) AS assignment_json,
 r.id AS revision,r.quiz_set_id
FROM teaching_library_entries l JOIN authored_revisions r ON r.id=l.current_revision_id
JOIN rich_text_documents d ON d.id=r.rich_text_document_id;
CREATE VIEW effective_assignments AS
SELECT COALESCE(r.title,a.title) AS title,
 CASE WHEN r.id IS NULL THEN a.description_json ELSE d.content_json END AS description_json,
 CASE WHEN r.id IS NULL THEN a.instructions ELSE '' END AS instructions,
 CASE WHEN r.id IS NULL THEN a.video_asset_id ELSE r.video_asset_id END AS video_asset_id,
 CASE WHEN r.id IS NULL THEN a.extra_time_seconds WHEN COALESCE(l.library_type,a.reuse_library_type)='unit' THEN NULL ELSE json_extract(r.assignment_settings_json,'$.extra_time_seconds') END AS extra_time_seconds,
 CASE WHEN r.id IS NULL THEN a.max_attempts WHEN COALESCE(l.library_type,a.reuse_library_type)='unit' THEN 1 ELSE COALESCE(json_extract(r.assignment_settings_json,'$.max_attempts'),1) END AS max_attempts,
 CASE WHEN r.id IS NULL THEN a.continuous_recording_only WHEN COALESCE(l.library_type,a.reuse_library_type)='unit' THEN 0 ELSE COALESCE(json_extract(r.assignment_settings_json,'$.continuous_recording_only'),0) END AS continuous_recording_only,
 CASE WHEN r.id IS NULL THEN a.text_response_required WHEN COALESCE(l.library_type,a.reuse_library_type)='unit' THEN 0 ELSE COALESCE(json_extract(r.assignment_settings_json,'$.text_response_required'),0) END AS text_response_required,
 CASE WHEN r.id IS NULL THEN a.video_response_required WHEN COALESCE(l.library_type,a.reuse_library_type)='unit' THEN 1 WHEN r.quiz_set_id IS NOT NULL THEN 0 ELSE COALESCE(json_extract(r.assignment_settings_json,'$.video_response_required'),1) END AS video_response_required,
 CASE WHEN r.id IS NULL THEN a.target WHEN COALESCE(l.library_type,a.reuse_library_type)='unit' THEN '' ELSE COALESCE(json_extract(r.assignment_settings_json,'$.target'),'') END AS target,
 r.id AS content_revision_id,CASE WHEN COALESCE(l.library_type,a.reuse_library_type)='unit' THEN NULL ELSE r.quiz_set_id END AS quiz_set_id,a.id,a.unit_id,a.position,a.has_submissions,a.archived_at,a.release_at,a.closes_at,a.timing_revision,a.schedule_starts_at,a.content_revision,a.library_id,a.pinned_revision_id,a.reuse_library_id,a.reuse_library_type
FROM assignments a LEFT JOIN teaching_library_entries l ON l.id=a.library_id
LEFT JOIN authored_revisions r ON r.id=COALESCE(l.current_revision_id,a.pinned_revision_id)
LEFT JOIN rich_text_documents d ON d.id=r.rich_text_document_id;
CREATE VIEW effective_unit_lessons AS
SELECT COALESCE(r.title,l.base_title) AS base_title,
 CASE WHEN r.id IS NULL THEN l.base_description_json ELSE d.content_json END AS base_description_json,
 CASE WHEN r.id IS NULL THEN l.base_asset_id ELSE r.video_asset_id END AS base_asset_id,
 CASE WHEN r.id IS NULL THEN l.title_override ELSE NULL END AS title_override,
 CASE WHEN r.id IS NULL THEN l.description_override_json ELSE NULL END AS description_override_json,
 CASE WHEN r.id IS NULL THEN l.video_mode ELSE 'inherit' END AS video_mode,
 r.id AS content_revision_id,l.id,l.unit_id,l.source_library_id,l.source_feedback_id,l.asset_override_id,l.pending_job_id,l.position,l.hidden,l.created_at,l.updated_at,l.committed_job_id,l.archived_at,l.starts_at,l.comments_private,l.library_id,l.pinned_revision_id,l.reuse_library_id
FROM unit_lessons l LEFT JOIN teaching_library_entries t ON t.id=l.library_id
LEFT JOIN authored_revisions r ON r.id=COALESCE(t.current_revision_id,l.pinned_revision_id)
LEFT JOIN rich_text_documents d ON d.id=r.rich_text_document_id;
CREATE TABLE assignment_creation_requests (
 owner_id TEXT NOT NULL REFERENCES users(id),client_creation_id TEXT NOT NULL,
 assignment_id TEXT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
 request_json TEXT NOT NULL, PRIMARY KEY(owner_id,client_creation_id)
);
-- SQL assertions turn a lost compare-and-swap into a batch rollback.
CREATE TABLE content_transition_guards (token TEXT PRIMARY KEY, valid INTEGER NOT NULL CHECK(valid=1));
-- Response writes and their locks are one transaction, including imported responses.
CREATE TRIGGER shared_quiz_answer_lock AFTER INSERT ON quiz_answers BEGIN
 INSERT OR IGNORE INTO media_replacement_locks VALUES('assignment:'||NEW.assignment_id,NEW.answered_at,'quiz_answer',NEW.participant_id);
END;
CREATE TRIGGER shared_timed_start_lock AFTER INSERT ON evaluation_attempts BEGIN
 INSERT OR IGNORE INTO media_replacement_locks VALUES('assignment:'||NEW.assignment_id,NEW.started_at,'timed_attempt_start',NEW.participant_id);
END;
CREATE TRIGGER shared_timed_retake_lock AFTER UPDATE OF attempt_count ON evaluation_attempts WHEN NEW.attempt_count>OLD.attempt_count BEGIN
 INSERT OR IGNORE INTO media_replacement_locks VALUES('assignment:'||NEW.assignment_id,NEW.started_at,'timed_attempt_start',NEW.participant_id);
END;
CREATE TRIGGER shared_imported_response_lock AFTER INSERT ON assignment_inbox_reviews BEGIN
 INSERT OR IGNORE INTO media_replacement_locks VALUES('assignment:'||NEW.assignment_id,NEW.created_at,'teacher_imported_response',NEW.teacher_id);
END;
CREATE TRIGGER shared_final_response_lock AFTER INSERT ON submission_intents BEGIN
 INSERT OR IGNORE INTO media_replacement_locks VALUES('assignment:'||NEW.assignment_id,NEW.created_at,'final_submission',NEW.student_id);
END;

CREATE VIEW effective_quiz_questions AS SELECT q.*,a.id AS assignment_id FROM quiz_questions q JOIN effective_assignments a ON a.quiz_set_id=q.quiz_set_id;

CREATE TRIGGER shared_lesson_order_delete AFTER DELETE ON unit_lessons BEGIN DELETE FROM unit_content_order WHERE item_kind='lesson' AND item_id=OLD.id; END;
CREATE TRIGGER shared_assignment_order_delete AFTER DELETE ON assignments BEGIN DELETE FROM unit_content_order WHERE item_kind='assignment' AND item_id=OLD.id; END;

CREATE TRIGGER shared_assignment_history AFTER INSERT ON media_replacement_locks
WHEN NEW.destination_key LIKE 'assignment:%' BEGIN
 UPDATE assignments SET has_submissions=1 WHERE 'assignment:'||id=NEW.destination_key;
END;

-- library: separately versioned document reference set; no writes when unchanged.
ALTER TABLE teaching_library_entries ADD COLUMN asset_set_signature BLOB;
ALTER TABLE teaching_library_entries ADD COLUMN asset_set_pending_ids TEXT;
CREATE TRIGGER media_ref_library_insert AFTER INSERT ON teaching_library_entries
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='library' AND source_id=NEW.id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.owner_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.owner_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'library',NEW.id,j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.owner_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.owner_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='library' AND source_id=NEW.id AND asset_id=j.value);
  UPDATE teaching_library_entries SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='library' AND source_id=NEW.id)=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE id=NEW.id;
END;
CREATE TRIGGER media_ref_library_update AFTER UPDATE OF asset_set_pending_ids ON teaching_library_entries
WHEN NEW.asset_set_pending_ids IS NOT NULL BEGIN
  DELETE FROM media_references WHERE source_type='library' AND source_id=NEW.id
    AND (asset_id NOT IN (SELECT value FROM json_each(NEW.asset_set_pending_ids)) OR NOT (CASE WHEN substr(media_references.asset_id,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.owner_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=media_references.asset_id AND a.owner_id=NEW.owner_id) END));
  INSERT INTO media_references(source_type,source_id,asset_id)
    SELECT 'library',NEW.id,j.value FROM json_each(NEW.asset_set_pending_ids) j
    WHERE (CASE WHEN substr(j.value,1,11)='attachment:' THEN EXISTS(SELECT 1 FROM rich_text_attachments a WHERE a.id=j.value AND a.owner_id=NEW.owner_id) ELSE EXISTS(SELECT 1 FROM assets a WHERE a.id=j.value AND a.owner_id=NEW.owner_id) END) AND NOT EXISTS(SELECT 1 FROM media_references WHERE source_type='library' AND source_id=NEW.id AND asset_id=j.value);
  UPDATE teaching_library_entries SET asset_set_signature=CASE WHEN
    (SELECT COUNT(*) FROM media_references WHERE source_type='library' AND source_id=NEW.id)=json_array_length(NEW.asset_set_pending_ids)
    THEN NEW.asset_set_signature ELSE NULL END, asset_set_pending_ids=NULL WHERE id=NEW.id;
END;
CREATE TRIGGER media_ref_library_delete AFTER DELETE ON teaching_library_entries
BEGIN
  DELETE FROM media_references WHERE source_type='library' AND source_id=OLD.id;
END;
