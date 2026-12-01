-- Additive lifecycle foundation. Activation is deliberately separate from migration.
CREATE TABLE content_lifecycle_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1),active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)));
INSERT INTO content_lifecycle_policy VALUES(1,0);
ALTER TABLE classes ADD COLUMN publication_state TEXT NOT NULL DEFAULT 'published' CHECK(publication_state IN ('draft','published'));
ALTER TABLE classes ADD COLUMN first_published_at INTEGER;
ALTER TABLE classes ADD COLUMN lifecycle_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE classes ADD COLUMN deleted_at INTEGER;
ALTER TABLE classes ADD COLUMN end_origin TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE units ADD COLUMN publication_state TEXT NOT NULL DEFAULT 'published' CHECK(publication_state IN ('draft','published'));
ALTER TABLE units ADD COLUMN first_published_at INTEGER;
ALTER TABLE units ADD COLUMN lifecycle_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE units ADD COLUMN deleted_at INTEGER;
ALTER TABLE units ADD COLUMN end_origin TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE unit_lessons ADD COLUMN publication_state TEXT NOT NULL DEFAULT 'published' CHECK(publication_state IN ('draft','published'));
ALTER TABLE unit_lessons ADD COLUMN first_published_at INTEGER;
ALTER TABLE unit_lessons ADD COLUMN lifecycle_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE unit_lessons ADD COLUMN deleted_at INTEGER;
ALTER TABLE unit_lessons ADD COLUMN end_origin TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE assignments ADD COLUMN publication_state TEXT NOT NULL DEFAULT 'published' CHECK(publication_state IN ('draft','published'));
ALTER TABLE assignments ADD COLUMN first_published_at INTEGER;
ALTER TABLE assignments ADD COLUMN lifecycle_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assignments ADD COLUMN deleted_at INTEGER;
ALTER TABLE assignments ADD COLUMN end_origin TEXT NOT NULL DEFAULT 'legacy';
ALTER TABLE units ADD COLUMN ends_at INTEGER;
ALTER TABLE unit_lessons ADD COLUMN ends_at INTEGER;
ALTER TABLE classes ADD COLUMN hierarchy_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assignments ADD COLUMN due_at INTEGER;
ALTER TABLE assignments ADD COLUMN grace_days INTEGER NOT NULL DEFAULT 0 CHECK(grace_days>=0 AND grace_days=CAST(grace_days AS INTEGER));
ALTER TABLE assignments ADD COLUMN window_generation INTEGER NOT NULL DEFAULT 1;
UPDATE assignments SET publication_state=CASE WHEN release_at IS NULL OR archived_at IS NOT NULL THEN 'draft' ELSE 'published' END;
UPDATE units SET ends_at=(SELECT ends_at FROM classes WHERE id=units.class_id);
UPDATE unit_lessons SET ends_at=(SELECT ends_at FROM units WHERE id=unit_lessons.unit_id);
UPDATE unit_lessons SET publication_state='draft' WHERE hidden=1 OR archived_at IS NOT NULL;
CREATE TABLE assignment_submission_heads(assignment_id TEXT NOT NULL REFERENCES assignments(id),student_id TEXT NOT NULL REFERENCES users(id),generation INTEGER NOT NULL DEFAULT 1,revision INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(assignment_id,student_id));
CREATE TABLE assignment_submission_revisions(id TEXT PRIMARY KEY,assignment_id TEXT NOT NULL REFERENCES assignments(id),student_id TEXT NOT NULL REFERENCES users(id),generation INTEGER NOT NULL CHECK(generation>=1),revision INTEGER NOT NULL CHECK(revision>=1),content_revision_id TEXT REFERENCES authored_revisions(id),submitted_text TEXT,acceptance_basis TEXT NOT NULL DEFAULT 'receipt' CHECK(acceptance_basis IN ('receipt','migration_boundary')),source_intent_id TEXT REFERENCES submission_intents(id),source_asset_id TEXT REFERENCES assets(id),workflow_id TEXT REFERENCES media_workflows(id),workflow_generation INTEGER,accepted_at INTEGER NOT NULL,UNIQUE(assignment_id,student_id,generation,revision),CHECK((workflow_id IS NULL)=(workflow_generation IS NULL)));
CREATE TABLE assignment_closures(id TEXT PRIMARY KEY,assignment_id TEXT NOT NULL REFERENCES assignments(id),window_generation INTEGER NOT NULL,scheduled_end INTEGER,closed_at INTEGER NOT NULL,reason TEXT NOT NULL,UNIQUE(assignment_id,window_generation));
CREATE TABLE assignment_student_closures(closure_id TEXT NOT NULL REFERENCES assignment_closures(id),submission_revision_id TEXT NOT NULL REFERENCES assignment_submission_revisions(id),student_id TEXT NOT NULL REFERENCES users(id),PRIMARY KEY(closure_id,student_id));
CREATE INDEX student_closure_lookup ON assignment_student_closures(student_id,closure_id);
CREATE TABLE class_labels(id TEXT PRIMARY KEY,owner_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,position INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 0,UNIQUE(owner_id,name));
CREATE TABLE class_label_memberships(label_id TEXT NOT NULL REFERENCES class_labels(id) ON DELETE CASCADE,class_id TEXT NOT NULL REFERENCES classes(id),PRIMARY KEY(label_id,class_id));
CREATE TABLE class_organizer_preferences(owner_id TEXT NOT NULL REFERENCES users(id),view TEXT NOT NULL,value_json TEXT NOT NULL,PRIMARY KEY(owner_id,view));
INSERT INTO class_labels(id,owner_id,name) SELECT 'legacy-archived:'||owner_id,owner_id,'Archived' FROM classes WHERE archived_at IS NOT NULL GROUP BY owner_id;
INSERT INTO class_label_memberships SELECT 'legacy-archived:'||owner_id,id FROM classes WHERE archived_at IS NOT NULL;
CREATE TRIGGER immutable_submission_revision_update BEFORE UPDATE ON assignment_submission_revisions BEGIN SELECT RAISE(ABORT,'Submitted revisions are immutable'); END;
CREATE TRIGGER immutable_submission_revision_delete BEFORE DELETE ON assignment_submission_revisions BEGIN SELECT RAISE(ABORT,'Submitted revisions are immutable'); END;
CREATE TRIGGER immutable_assignment_closure_update BEFORE UPDATE ON assignment_closures BEGIN SELECT RAISE(ABORT,'Closure history is immutable'); END;
CREATE TRIGGER immutable_assignment_closure_delete BEFORE DELETE ON assignment_closures BEGIN SELECT RAISE(ABORT,'Closure history is immutable'); END;

UPDATE classes SET first_published_at=created_at;
UPDATE units SET first_published_at=(SELECT created_at FROM classes WHERE id=units.class_id);
UPDATE unit_lessons SET first_published_at=(SELECT c.created_at FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=unit_lessons.unit_id) ;
UPDATE assignments SET first_published_at=(SELECT c.created_at FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=assignments.unit_id) WHERE release_at IS NOT NULL OR archived_at IS NOT NULL OR has_submissions=1;

-- Migration timestamps describe observation, never inferred historical acceptance.
CREATE TABLE content_lifecycle_migration_boundary(singleton INTEGER PRIMARY KEY CHECK(singleton=1),observed_at INTEGER NOT NULL);
INSERT INTO content_lifecycle_migration_boundary VALUES(1,CAST(strftime('%s','now') AS INTEGER)*1000);
CREATE TABLE assignment_legacy_cutoffs(assignment_id TEXT PRIMARY KEY REFERENCES assignments(id),stored_cutoff INTEGER,class_end INTEGER,effective_cutoff INTEGER,origin TEXT NOT NULL);
INSERT INTO assignment_legacy_cutoffs
SELECT a.id,a.closes_at,c.ends_at,CASE WHEN a.closes_at IS NULL THEN c.ends_at WHEN c.ends_at IS NULL THEN a.closes_at ELSE MIN(a.closes_at,c.ends_at) END,
CASE WHEN a.closes_at IS NULL THEN 'legacy_class' WHEN c.ends_at IS NOT NULL AND c.ends_at<a.closes_at THEN 'legacy_class_cap' ELSE 'legacy_assignment' END
FROM assignments a JOIN units u ON u.id=a.unit_id JOIN classes c ON c.id=u.class_id;
UPDATE assignments SET end_origin=(SELECT origin FROM assignment_legacy_cutoffs WHERE assignment_id=assignments.id);
-- Inactive mode leaves closes_at untouched: class extension must still extend inherited cutoffs.
ALTER TABLE content_lifecycle_policy ADD COLUMN submission_active INTEGER NOT NULL DEFAULT 0 CHECK(submission_active IN (0,1));
-- Conservative complete ordinary work only. Quiz/timed and unpinned historical definitions
-- remain legacy components, with a durable boundary instead of invented acceptance.
INSERT INTO assignment_submission_revisions(id,assignment_id,student_id,generation,revision,content_revision_id,submitted_text,acceptance_basis,source_intent_id,source_asset_id,workflow_id,workflow_generation,accepted_at)
SELECT 'migration:'||a.id||':'||p.student_id,a.id,p.student_id,1,1,a.content_revision_id,w.submitted_text,'migration_boundary',i.id,i.selected_asset_id,i.workflow_id,i.workflow_generation,b.observed_at
FROM effective_assignments a JOIN (SELECT assignment_id,student_id FROM assignment_participation UNION SELECT assignment_id,student_id FROM submission_intents UNION SELECT assignment_id,student_id FROM written_responses WHERE submitted_at IS NOT NULL) p ON p.assignment_id=a.id
CROSS JOIN content_lifecycle_migration_boundary b
LEFT JOIN written_responses w ON w.assignment_id=a.id AND w.student_id=p.student_id
LEFT JOIN submission_intents i ON i.assignment_id=a.id AND i.student_id=p.student_id
WHERE a.content_revision_id IS NOT NULL AND a.extra_time_seconds IS NULL AND a.quiz_set_id IS NULL
AND (a.text_response_required=1 OR a.video_response_required=1)
AND (a.text_response_required=0 OR (w.submitted_at IS NOT NULL AND length(trim(w.submitted_text))>0 AND w.content_revision_id=a.content_revision_id))
AND (a.video_response_required=0 OR (i.id IS NOT NULL AND (i.workflow_id IS NOT NULL OR i.selected_asset_id IS NOT NULL)))
-- A current live Library definition cannot prove the definition at legacy video acceptance.
AND (a.video_response_required=0 OR a.pinned_revision_id=a.content_revision_id);
INSERT INTO assignment_submission_heads SELECT assignment_id,student_id,generation,revision FROM assignment_submission_revisions;
CREATE TABLE assignment_legacy_components(assignment_id TEXT NOT NULL REFERENCES assignments(id),student_id TEXT NOT NULL REFERENCES users(id),observed_at INTEGER NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(assignment_id,student_id));
INSERT INTO assignment_legacy_components
SELECT p.assignment_id,p.student_id,b.observed_at,'legacy_components_require_reconciliation'
FROM (SELECT assignment_id,student_id FROM assignment_participation UNION SELECT assignment_id,student_id FROM submission_intents UNION SELECT assignment_id,student_id FROM written_responses) p CROSS JOIN content_lifecycle_migration_boundary b
WHERE NOT EXISTS(SELECT 1 FROM assignment_submission_heads h WHERE h.assignment_id=p.assignment_id AND h.student_id=p.student_id);
INSERT INTO assignment_closures
SELECT a.id||':1',a.id,1,c.effective_cutoff,b.observed_at,'migration_boundary'
FROM assignments a JOIN assignment_legacy_cutoffs c ON c.assignment_id=a.id CROSS JOIN content_lifecycle_migration_boundary b
WHERE c.effective_cutoff<=b.observed_at;
INSERT INTO assignment_student_closures
SELECT c.id,r.id,r.student_id FROM assignment_closures c JOIN assignment_submission_revisions r ON r.assignment_id=c.assignment_id;
CREATE TRIGGER immutable_student_closure_update BEFORE UPDATE ON assignment_student_closures BEGIN SELECT RAISE(ABORT,'Frozen cohort is immutable'); END;
CREATE TRIGGER immutable_student_closure_delete BEFORE DELETE ON assignment_student_closures BEGIN SELECT RAISE(ABORT,'Frozen cohort is immutable'); END;
CREATE VIEW assignment_retained_sources AS
SELECT r.id AS submission_revision_id,r.content_revision_id,r.workflow_id,r.workflow_generation,r.source_asset_id,a.video_asset_id AS authored_asset_id,a.rich_text_document_id,a.quiz_set_id
FROM assignment_submission_revisions r JOIN authored_revisions a ON a.id=r.content_revision_id;

DROP VIEW effective_assignments;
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
 r.id AS content_revision_id,CASE WHEN COALESCE(l.library_type,a.reuse_library_type)='unit' THEN NULL ELSE r.quiz_set_id END AS quiz_set_id,a.id,a.unit_id,a.position,a.has_submissions,a.archived_at,a.release_at,a.closes_at,a.timing_revision,a.schedule_starts_at,a.content_revision,a.library_id,a.pinned_revision_id,a.reuse_library_id,a.reuse_library_type,a.replacement_group_id,a.replacement_sequence,a.replaces_assignment_id,a.replacement_policy,a.replacement_effective_at,(SELECT g.revision FROM assignment_groups g WHERE g.id=a.replacement_group_id) AS replacement_group_revision,a.publication_state,a.first_published_at,a.lifecycle_revision,a.deleted_at,a.end_origin,a.due_at,a.grace_days,a.window_generation
FROM assignments a LEFT JOIN teaching_library_entries l ON l.id=a.library_id
LEFT JOIN authored_revisions r ON r.id=COALESCE(l.current_revision_id,a.pinned_revision_id)
LEFT JOIN rich_text_documents d ON d.id=r.rich_text_document_id;

DROP VIEW effective_unit_lessons;
CREATE VIEW effective_unit_lessons AS
SELECT COALESCE(r.title,l.base_title) AS base_title,
 CASE WHEN r.id IS NULL THEN l.base_description_json ELSE d.content_json END AS base_description_json,
 CASE WHEN r.id IS NULL THEN l.base_asset_id ELSE r.video_asset_id END AS base_asset_id,
 CASE WHEN r.id IS NULL THEN l.title_override ELSE NULL END AS title_override,
 CASE WHEN r.id IS NULL THEN l.description_override_json ELSE NULL END AS description_override_json,
 CASE WHEN r.id IS NULL THEN l.video_mode ELSE 'inherit' END AS video_mode,
 r.id AS content_revision_id,l.id,l.unit_id,l.source_library_id,l.source_feedback_id,l.asset_override_id,l.pending_job_id,l.position,l.hidden,l.created_at,l.updated_at,l.committed_job_id,l.archived_at,l.starts_at,l.comments_private,l.library_id,l.pinned_revision_id,l.reuse_library_id,l.publication_state,l.first_published_at,l.lifecycle_revision,l.deleted_at,l.end_origin,l.ends_at
FROM unit_lessons l LEFT JOIN teaching_library_entries t ON t.id=l.library_id
LEFT JOIN authored_revisions r ON r.id=COALESCE(t.current_revision_id,l.pinned_revision_id)
LEFT JOIN rich_text_documents d ON d.id=r.rich_text_document_id;

CREATE TRIGGER classes_lifecycle_update AFTER UPDATE OF starts_at,ends_at,publication_state,deleted_at ON classes WHEN NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.publication_state IS NOT OLD.publication_state OR NEW.deleted_at IS NOT OLD.deleted_at BEGIN
 UPDATE classes SET lifecycle_revision=OLD.lifecycle_revision+1 WHERE id=NEW.id;
 UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id IN (OLD.id,NEW.id);
END;

CREATE TRIGGER units_lifecycle_update AFTER UPDATE OF position,class_id,starts_at,ends_at,publication_state,deleted_at ON units WHEN NEW.position IS NOT OLD.position OR NEW.class_id IS NOT OLD.class_id OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.publication_state IS NOT OLD.publication_state OR NEW.deleted_at IS NOT OLD.deleted_at BEGIN
 UPDATE units SET lifecycle_revision=OLD.lifecycle_revision+1 WHERE id=NEW.id;
 UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id IN (OLD.class_id,NEW.class_id);
END;
CREATE TRIGGER units_hierarchy_insert AFTER INSERT ON units BEGIN UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id=NEW.class_id; END;
CREATE TRIGGER units_hierarchy_delete AFTER DELETE ON units BEGIN UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id=OLD.class_id; END;

CREATE TRIGGER assignments_lifecycle_update AFTER UPDATE OF position,unit_id,release_at,schedule_starts_at,closes_at,due_at,grace_days,publication_state,deleted_at,archived_at,replacement_effective_at ON assignments WHEN NEW.position IS NOT OLD.position OR NEW.unit_id IS NOT OLD.unit_id OR NEW.release_at IS NOT OLD.release_at OR NEW.schedule_starts_at IS NOT OLD.schedule_starts_at OR NEW.closes_at IS NOT OLD.closes_at OR NEW.due_at IS NOT OLD.due_at OR NEW.grace_days IS NOT OLD.grace_days OR NEW.publication_state IS NOT OLD.publication_state OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.archived_at IS NOT OLD.archived_at OR NEW.replacement_effective_at IS NOT OLD.replacement_effective_at BEGIN
 UPDATE assignments SET lifecycle_revision=OLD.lifecycle_revision+1 WHERE id=NEW.id;
 UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id IN ((SELECT class_id FROM units WHERE id=OLD.unit_id),(SELECT class_id FROM units WHERE id=NEW.unit_id));
END;
CREATE TRIGGER assignments_hierarchy_insert AFTER INSERT ON assignments BEGIN UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id=(SELECT class_id FROM units WHERE id=NEW.unit_id); END;
CREATE TRIGGER assignments_hierarchy_delete AFTER DELETE ON assignments BEGIN UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id=(SELECT class_id FROM units WHERE id=OLD.unit_id); END;

CREATE TRIGGER unit_lessons_lifecycle_update AFTER UPDATE OF position,unit_id,starts_at,ends_at,publication_state,deleted_at,hidden,archived_at ON unit_lessons WHEN NEW.position IS NOT OLD.position OR NEW.unit_id IS NOT OLD.unit_id OR NEW.starts_at IS NOT OLD.starts_at OR NEW.ends_at IS NOT OLD.ends_at OR NEW.publication_state IS NOT OLD.publication_state OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.hidden IS NOT OLD.hidden OR NEW.archived_at IS NOT OLD.archived_at BEGIN
 UPDATE unit_lessons SET lifecycle_revision=OLD.lifecycle_revision+1 WHERE id=NEW.id;
 UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id IN ((SELECT class_id FROM units WHERE id=OLD.unit_id),(SELECT class_id FROM units WHERE id=NEW.unit_id));
END;
CREATE TRIGGER unit_lessons_hierarchy_insert AFTER INSERT ON unit_lessons BEGIN UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id=(SELECT class_id FROM units WHERE id=NEW.unit_id); END;
CREATE TRIGGER unit_lessons_hierarchy_delete AFTER DELETE ON unit_lessons BEGIN UPDATE classes SET hierarchy_revision=hierarchy_revision+1 WHERE id=(SELECT class_id FROM units WHERE id=OLD.unit_id); END;

-- Prevent cross-student/assignment pointers even for future non-HTTP writers.
CREATE TRIGGER submission_head_insert BEFORE INSERT ON assignment_submission_heads BEGIN
 SELECT RAISE(ABORT,'Submission head revision missing') WHERE NOT EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.assignment_id=NEW.assignment_id AND r.student_id=NEW.student_id AND r.generation=NEW.generation AND r.revision=NEW.revision);
END;
CREATE TRIGGER submission_head_update BEFORE UPDATE ON assignment_submission_heads BEGIN
 SELECT RAISE(ABORT,'Submission head revision missing') WHERE NOT EXISTS(SELECT 1 FROM assignment_submission_revisions r WHERE r.assignment_id=NEW.assignment_id AND r.student_id=NEW.student_id AND r.generation=NEW.generation AND r.revision=NEW.revision);
END;
CREATE TRIGGER student_closure_insert BEFORE INSERT ON assignment_student_closures BEGIN
 SELECT RAISE(ABORT,'Frozen revision does not match cohort') WHERE NOT EXISTS(SELECT 1 FROM assignment_submission_revisions r JOIN assignment_closures c ON c.assignment_id=r.assignment_id WHERE c.id=NEW.closure_id AND r.id=NEW.submission_revision_id AND r.student_id=NEW.student_id);
END;
