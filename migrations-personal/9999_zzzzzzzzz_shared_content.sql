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
CREATE TRIGGER unit_library_child_delete AFTER DELETE ON teaching_library_entries BEGIN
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
