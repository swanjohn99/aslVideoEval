-- Classes Data experiment ONLY. Never apply to the live LMS database.
CREATE TABLE experiment_state (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 lifecycle_mode TEXT NOT NULL DEFAULT 'experiment',
 writes_available INTEGER NOT NULL DEFAULT 1 CHECK(writes_available IN(0,1)),
 clock_mode TEXT NOT NULL DEFAULT 'real' CHECK(clock_mode IN('real','fixture')),
 fixture_time INTEGER NOT NULL DEFAULT 0 CHECK(fixture_time>=0),
 clock_revision INTEGER NOT NULL DEFAULT 0 CHECK(clock_revision>=0)
);
INSERT INTO experiment_state(singleton) VALUES(1);
CREATE TABLE chunks (
 teacher_id TEXT NOT NULL, chunk_id TEXT NOT NULL, gzip BLOB NOT NULL,
 raw_bytes INTEGER NOT NULL CHECK(raw_bytes BETWEEN 1 AND 1000000),
 gzip_bytes INTEGER NOT NULL CHECK(gzip_bytes>0 AND gzip_bytes<1800000 AND length(gzip)=gzip_bytes),
 raw_sha256 TEXT NOT NULL CHECK(length(raw_sha256)=64),
 PRIMARY KEY(teacher_id,chunk_id), CHECK(chunk_id=teacher_id||':'||raw_sha256)
);
CREATE TABLE save_staging (
 teacher_id TEXT NOT NULL, save_id TEXT NOT NULL, request_hash TEXT CHECK(request_hash IS NULL OR length(request_hash)=64),
 state TEXT NOT NULL CHECK(state IN('staging','committed','abandoned')),
 created_at INTEGER NOT NULL CHECK(created_at>=0), expires_at INTEGER NOT NULL CHECK(expires_at>=created_at),
 PRIMARY KEY(teacher_id,save_id)
);
CREATE TABLE staging_chunks (
 teacher_id TEXT NOT NULL, save_id TEXT NOT NULL, chunk_id TEXT NOT NULL,
 PRIMARY KEY(teacher_id,save_id,chunk_id),
 FOREIGN KEY(teacher_id,save_id) REFERENCES save_staging(teacher_id,save_id),
 FOREIGN KEY(teacher_id,chunk_id) REFERENCES chunks(teacher_id,chunk_id)
);
CREATE TABLE generation_candidates (
 teacher_id TEXT NOT NULL, candidate_id TEXT NOT NULL, save_id TEXT NOT NULL, request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
 state TEXT NOT NULL CHECK(state IN('staging','sealed','committed','abandoned')),
 revision INTEGER NOT NULL CHECK(revision>=0), archive_catalog_revision INTEGER NOT NULL CHECK(archive_catalog_revision>=0),
 expected_revision INTEGER NOT NULL CHECK(expected_revision>=0), expected_activity INTEGER NOT NULL CHECK(expected_activity>=0),
 expected_policy INTEGER NOT NULL CHECK(expected_policy>=0), clock_revision INTEGER NOT NULL CHECK(clock_revision>=0),
 action_time INTEGER NOT NULL CHECK(action_time>=0), valid_from INTEGER, valid_until INTEGER,
 manifest_root_id TEXT, manifest_hash TEXT, root_json TEXT, document_count INTEGER NOT NULL DEFAULT 0 CHECK(document_count>=0),
 class_count INTEGER NOT NULL DEFAULT 0 CHECK(class_count>=0),
 policy_changed INTEGER NOT NULL DEFAULT 0 CHECK(policy_changed IN(0,1)),
 CHECK(valid_from IS NULL OR valid_until IS NULL OR valid_from<valid_until),
 PRIMARY KEY(teacher_id,candidate_id),
 FOREIGN KEY(teacher_id,save_id) REFERENCES save_staging(teacher_id,save_id)
);
CREATE TABLE documents (
 teacher_id TEXT NOT NULL, doc_id TEXT NOT NULL, candidate_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('working-class','archived-class','catalog','manifest','class-view','definition','personal-history','reconciliations','descriptor-page')),
 raw_sha256 TEXT NOT NULL CHECK(length(raw_sha256)=64), raw_bytes INTEGER NOT NULL CHECK(raw_bytes>=0),
 chunk_manifest_root TEXT, PRIMARY KEY(teacher_id,doc_id),
 FOREIGN KEY(teacher_id,candidate_id) REFERENCES generation_candidates(teacher_id,candidate_id)
);
CREATE TABLE document_chunks (
 teacher_id TEXT NOT NULL, doc_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal>=0), chunk_id TEXT NOT NULL,
 PRIMARY KEY(teacher_id,doc_id,ordinal),
 FOREIGN KEY(teacher_id,doc_id) REFERENCES documents(teacher_id,doc_id),
 FOREIGN KEY(teacher_id,chunk_id) REFERENCES chunks(teacher_id,chunk_id)
);
CREATE INDEX document_chunks_chunk ON document_chunks(teacher_id,chunk_id);
CREATE TABLE descriptor_pages (
 teacher_id TEXT NOT NULL, doc_id TEXT NOT NULL, page_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal>=0),
 generation_id TEXT NOT NULL, page_json TEXT NOT NULL,
 PRIMARY KEY(teacher_id,doc_id,page_id),
 FOREIGN KEY(teacher_id,doc_id) REFERENCES documents(teacher_id,doc_id),
 FOREIGN KEY(teacher_id,generation_id) REFERENCES generation_candidates(teacher_id,candidate_id)
);
CREATE TABLE teacher_heads (
 teacher_id TEXT NOT NULL PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>=0),
 generation_id TEXT NOT NULL, manifest_root_id TEXT NOT NULL, archive_catalog_revision INTEGER NOT NULL CHECK(archive_catalog_revision>=0),
 activity_epoch INTEGER NOT NULL DEFAULT 0 CHECK(activity_epoch>=0), policy_epoch INTEGER NOT NULL DEFAULT 0 CHECK(policy_epoch>=0),
 FOREIGN KEY(teacher_id,generation_id) REFERENCES generation_candidates(teacher_id,candidate_id),
 FOREIGN KEY(teacher_id,manifest_root_id) REFERENCES documents(teacher_id,doc_id)
);
CREATE TABLE class_index (
 teacher_id TEXT NOT NULL, class_id TEXT NOT NULL,
 activity_epoch INTEGER NOT NULL DEFAULT 0 CHECK(activity_epoch>=0),
 policy_revision INTEGER NOT NULL DEFAULT 0 CHECK(policy_revision>=0),
 PRIMARY KEY(teacher_id,class_id)
);
CREATE TABLE class_states (
 teacher_id TEXT NOT NULL, class_generation_id TEXT NOT NULL, candidate_id TEXT NOT NULL, class_id TEXT NOT NULL,
 class_revision INTEGER NOT NULL CHECK(class_revision>=0), starts_at INTEGER, ends_at INTEGER,
 publication_state TEXT NOT NULL CHECK(publication_state IN('draft','published')),
 archive_partition TEXT NOT NULL CHECK(archive_partition IN('working','archived')),
 document_id TEXT NOT NULL, policy_hash TEXT NOT NULL, policy_generation_revision INTEGER NOT NULL DEFAULT 0 CHECK(policy_generation_revision>=0),
 PRIMARY KEY(teacher_id,class_generation_id), UNIQUE(teacher_id,class_generation_id,class_id),
 FOREIGN KEY(teacher_id,class_id) REFERENCES class_index(teacher_id,class_id),
 FOREIGN KEY(teacher_id,candidate_id) REFERENCES generation_candidates(teacher_id,candidate_id),
 FOREIGN KEY(teacher_id,document_id) REFERENCES documents(teacher_id,doc_id)
);
CREATE INDEX class_archive ON class_states(teacher_id,archive_partition,class_id);
CREATE TABLE generation_classes (
 teacher_id TEXT NOT NULL, generation_id TEXT NOT NULL, class_id TEXT NOT NULL, class_generation_id TEXT NOT NULL,
 ordinal INTEGER NOT NULL CHECK(ordinal>=0),
 PRIMARY KEY(teacher_id,generation_id,class_id), UNIQUE(teacher_id,generation_id,ordinal),
 FOREIGN KEY(teacher_id,generation_id) REFERENCES generation_candidates(teacher_id,candidate_id),
 FOREIGN KEY(teacher_id,class_generation_id,class_id) REFERENCES class_states(teacher_id,class_generation_id,class_id)
);
CREATE TABLE assignment_versions (
 teacher_id TEXT NOT NULL, assignment_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
 definition_revision TEXT NOT NULL CHECK(length(definition_revision)=64), class_id TEXT NOT NULL, group_id TEXT NOT NULL, document_id TEXT NOT NULL,
 PRIMARY KEY(teacher_id,assignment_id,version,definition_revision),
 UNIQUE(teacher_id,class_id,assignment_id,version,definition_revision),
 FOREIGN KEY(teacher_id,class_id) REFERENCES class_index(teacher_id,class_id),
 FOREIGN KEY(teacher_id,document_id) REFERENCES documents(teacher_id,doc_id)
);
CREATE TABLE version_states (
 teacher_id TEXT NOT NULL, class_generation_id TEXT NOT NULL, class_id TEXT NOT NULL,
 assignment_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0), definition_revision TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN('draft','published')), starts_at INTEGER NOT NULL CHECK(starts_at>=0), closes_at INTEGER,
 PRIMARY KEY(teacher_id,class_generation_id,assignment_id,version),
 FOREIGN KEY(teacher_id,class_generation_id,class_id) REFERENCES class_states(teacher_id,class_generation_id,class_id),
 FOREIGN KEY(teacher_id,class_id,assignment_id,version,definition_revision) REFERENCES assignment_versions(teacher_id,class_id,assignment_id,version,definition_revision)
);
CREATE TABLE version_rosters (
 teacher_id TEXT NOT NULL, class_generation_id TEXT NOT NULL, assignment_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version>0),
 student_id TEXT NOT NULL, eligible INTEGER NOT NULL CHECK(eligible IN(0,1)), policy_revision INTEGER NOT NULL CHECK(policy_revision>=0),
 PRIMARY KEY(teacher_id,class_generation_id,assignment_id,version,student_id),
 FOREIGN KEY(teacher_id,class_generation_id,assignment_id,version) REFERENCES version_states(teacher_id,class_generation_id,assignment_id,version)
);
CREATE TABLE memberships (
 teacher_id TEXT NOT NULL, class_id TEXT NOT NULL, student_id TEXT NOT NULL,
 active INTEGER NOT NULL CHECK(active IN(0,1)), revision INTEGER NOT NULL CHECK(revision>=0),
 PRIMARY KEY(teacher_id,class_id,student_id),
 FOREIGN KEY(teacher_id,class_id) REFERENCES class_index(teacher_id,class_id)
);
CREATE INDEX membership_student ON memberships(student_id,active,teacher_id,class_id);
CREATE TABLE activity (
 teacher_id TEXT NOT NULL,event_id TEXT NOT NULL,student_id TEXT NOT NULL,client_event_id TEXT NOT NULL,
 class_id TEXT NOT NULL,assignment_id TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>0),definition_revision TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('started','submitted')),accepted_at INTEGER NOT NULL CHECK(accepted_at>=0),
 expected_policy_revision INTEGER NOT NULL CHECK(expected_policy_revision>=0), activity_epoch INTEGER NOT NULL CHECK(activity_epoch>0),
 PRIMARY KEY(teacher_id,event_id),UNIQUE(teacher_id,student_id,client_event_id),
 UNIQUE(teacher_id,student_id,event_id,assignment_id,version,definition_revision),
 FOREIGN KEY(teacher_id,class_id,assignment_id,version,definition_revision) REFERENCES assignment_versions(teacher_id,class_id,assignment_id,version,definition_revision)
);
CREATE INDEX activity_class ON activity(teacher_id,class_id,assignment_id,version,definition_revision);
CREATE INDEX activity_student ON activity(student_id,client_event_id);
CREATE TABLE personal_history (
 teacher_id TEXT NOT NULL,student_id TEXT NOT NULL,artifact_id TEXT NOT NULL,
 assignment_id TEXT NOT NULL,version INTEGER NOT NULL CHECK(version>0),definition_revision TEXT NOT NULL,event_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN('own-submission','returned-feedback')),document_id TEXT,
 PRIMARY KEY(teacher_id,student_id,artifact_id),
 FOREIGN KEY(teacher_id,student_id,event_id,assignment_id,version,definition_revision) REFERENCES activity(teacher_id,student_id,event_id,assignment_id,version,definition_revision),
 FOREIGN KEY(teacher_id,document_id) REFERENCES documents(teacher_id,doc_id)
);
CREATE INDEX history_student ON personal_history(student_id,assignment_id,version);
CREATE TABLE student_preferences (
 student_id TEXT NOT NULL,scope TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=0),values_json TEXT NOT NULL,
 PRIMARY KEY(student_id,scope)
);
CREATE TABLE projection_states (
 teacher_id TEXT NOT NULL,class_generation_id TEXT NOT NULL,class_revision INTEGER NOT NULL CHECK(class_revision>=0),
 view_revision INTEGER NOT NULL CHECK(view_revision>=0),document_id TEXT NOT NULL,
 PRIMARY KEY(teacher_id,class_generation_id),
 FOREIGN KEY(teacher_id,class_generation_id) REFERENCES class_states(teacher_id,class_generation_id),
 FOREIGN KEY(teacher_id,document_id) REFERENCES documents(teacher_id,doc_id)
);
CREATE TABLE archive_records (
 teacher_id TEXT NOT NULL,generation_id TEXT NOT NULL,ordinal INTEGER NOT NULL CHECK(ordinal>=0),record_json TEXT NOT NULL,
 PRIMARY KEY(teacher_id,generation_id,ordinal),
 FOREIGN KEY(teacher_id,generation_id) REFERENCES generation_candidates(teacher_id,candidate_id)
);
CREATE TABLE save_receipts (
 teacher_id TEXT NOT NULL,save_id TEXT NOT NULL,request_hash TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=0),
 generation_id TEXT NOT NULL,result TEXT NOT NULL CHECK(length(CAST(result AS BLOB))<=16384),
 accepted_at INTEGER NOT NULL CHECK(accepted_at>=0),
 PRIMARY KEY(teacher_id,save_id),
 FOREIGN KEY(teacher_id,save_id) REFERENCES save_staging(teacher_id,save_id),
 FOREIGN KEY(teacher_id,generation_id) REFERENCES generation_candidates(teacher_id,candidate_id)
);
CREATE TABLE membership_receipts (
 teacher_id TEXT NOT NULL,operation_id TEXT NOT NULL,command_json TEXT NOT NULL,result_json TEXT NOT NULL,
 PRIMARY KEY(teacher_id,operation_id)
);
CREATE TABLE transition_guards (token TEXT NOT NULL PRIMARY KEY,valid INTEGER NOT NULL CHECK(valid=1), accepted_at INTEGER NOT NULL CHECK(accepted_at>=0));
CREATE VIEW active_classes AS
 SELECT h.teacher_id,h.generation_id,h.policy_epoch,h.activity_epoch AS teacher_activity_epoch,
 g.class_id,g.class_generation_id,c.class_revision,c.publication_state,c.archive_partition,
 c.document_id,c.policy_hash,c.policy_generation_revision+i.policy_revision AS policy_revision,i.activity_epoch
 FROM teacher_heads h JOIN generation_classes g ON g.teacher_id=h.teacher_id AND g.generation_id=h.generation_id
 JOIN class_states c ON c.teacher_id=g.teacher_id AND c.class_generation_id=g.class_generation_id
 JOIN class_index i ON i.teacher_id=g.teacher_id AND i.class_id=g.class_id;
CREATE VIEW experiment_clock AS SELECT clock_revision,writes_available,
 CASE clock_mode WHEN 'fixture' THEN fixture_time ELSE CAST(unixepoch('subsec')*1000 AS INTEGER) END AS now
 FROM experiment_state WHERE singleton=1;
CREATE TRIGGER activity_validate BEFORE INSERT ON activity BEGIN
 SELECT CASE WHEN NOT EXISTS(
 SELECT 1 FROM active_classes c
 JOIN memberships m ON m.teacher_id=c.teacher_id AND m.class_id=c.class_id AND m.student_id=NEW.student_id AND m.active=1
 JOIN version_states v ON v.teacher_id=c.teacher_id AND v.class_generation_id=c.class_generation_id
 JOIN version_rosters r ON r.teacher_id=v.teacher_id AND r.class_generation_id=v.class_generation_id AND r.assignment_id=v.assignment_id AND r.version=v.version AND r.student_id=NEW.student_id AND r.eligible=1
 CROSS JOIN experiment_clock t
 WHERE c.teacher_id=NEW.teacher_id AND c.class_id=NEW.class_id AND c.policy_revision=NEW.expected_policy_revision
 AND v.assignment_id=NEW.assignment_id AND v.version=NEW.version AND v.definition_revision=NEW.definition_revision
 AND c.publication_state='published' AND v.state='published' AND t.writes_available=1
 AND NEW.accepted_at=t.now AND NEW.activity_epoch=c.teacher_activity_epoch+1
 AND t.now>=v.starts_at AND (v.closes_at IS NULL OR t.now<v.closes_at)
 ) THEN RAISE(ABORT,'activity fence') END;
END;
CREATE TRIGGER activity_epoch_insert AFTER INSERT ON activity BEGIN
 UPDATE class_index SET activity_epoch=activity_epoch+1 WHERE teacher_id=NEW.teacher_id AND class_id=NEW.class_id;
 UPDATE teacher_heads SET activity_epoch=activity_epoch+1 WHERE teacher_id=NEW.teacher_id;
END;
-- Accepted events are immutable; corrections must be explicit new events.
CREATE TRIGGER activity_no_update BEFORE UPDATE ON activity BEGIN SELECT RAISE(ABORT,'immutable activity'); END;
CREATE TRIGGER activity_no_delete BEFORE DELETE ON activity BEGIN SELECT RAISE(ABORT,'immutable activity'); END;
CREATE TRIGGER definition_no_update BEFORE UPDATE ON assignment_versions BEGIN SELECT RAISE(ABORT,'immutable definition'); END;
CREATE TRIGGER definition_no_delete BEFORE DELETE ON assignment_versions BEGIN SELECT RAISE(ABORT,'immutable definition'); END;
CREATE TRIGGER chunk_no_update BEFORE UPDATE ON chunks BEGIN SELECT RAISE(ABORT,'immutable chunk'); END;
CREATE TRIGGER candidate_transition BEFORE UPDATE ON generation_candidates WHEN
 OLD.state IN('committed','abandoned') OR (OLD.state='sealed' AND (
 NEW.state NOT IN('committed','abandoned') OR NEW.request_hash IS NOT OLD.request_hash OR NEW.revision IS NOT OLD.revision
 OR NEW.archive_catalog_revision IS NOT OLD.archive_catalog_revision OR NEW.manifest_root_id IS NOT OLD.manifest_root_id
 OR NEW.manifest_hash IS NOT OLD.manifest_hash OR NEW.root_json IS NOT OLD.root_json OR NEW.expected_revision IS NOT OLD.expected_revision
 OR NEW.expected_activity IS NOT OLD.expected_activity OR NEW.expected_policy IS NOT OLD.expected_policy
 OR NEW.clock_revision IS NOT OLD.clock_revision OR NEW.valid_from IS NOT OLD.valid_from OR NEW.valid_until IS NOT OLD.valid_until
 OR NEW.action_time IS NOT OLD.action_time OR NEW.class_count IS NOT OLD.class_count OR NEW.document_count IS NOT OLD.document_count
 OR NEW.policy_changed IS NOT OLD.policy_changed OR NEW.save_id IS NOT OLD.save_id OR NEW.teacher_id IS NOT OLD.teacher_id OR NEW.candidate_id IS NOT OLD.candidate_id
 )) BEGIN SELECT RAISE(ABORT,'immutable candidate'); END;

CREATE TRIGGER documents_guard_insert BEFORE INSERT ON documents WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.candidate_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER documents_guard_update BEFORE UPDATE ON documents WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.candidate_id),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.candidate_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER documents_guard_delete BEFORE DELETE ON documents WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.candidate_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER document_chunks_guard_insert BEFORE INSERT ON document_chunks WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=(SELECT candidate_id FROM documents WHERE teacher_id=NEW.teacher_id AND doc_id=NEW.doc_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER document_chunks_guard_update BEFORE UPDATE ON document_chunks WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=(SELECT candidate_id FROM documents WHERE teacher_id=OLD.teacher_id AND doc_id=OLD.doc_id)),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=(SELECT candidate_id FROM documents WHERE teacher_id=NEW.teacher_id AND doc_id=NEW.doc_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER document_chunks_guard_delete BEFORE DELETE ON document_chunks WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=(SELECT candidate_id FROM documents WHERE teacher_id=OLD.teacher_id AND doc_id=OLD.doc_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER descriptor_pages_guard_insert BEFORE INSERT ON descriptor_pages WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER descriptor_pages_guard_update BEFORE UPDATE ON descriptor_pages WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.generation_id),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER descriptor_pages_guard_delete BEFORE DELETE ON descriptor_pages WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER class_states_guard_insert BEFORE INSERT ON class_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.candidate_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER class_states_guard_update BEFORE UPDATE ON class_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.candidate_id),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.candidate_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER class_states_guard_delete BEFORE DELETE ON class_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.candidate_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER generation_classes_guard_insert BEFORE INSERT ON generation_classes WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER generation_classes_guard_update BEFORE UPDATE ON generation_classes WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.generation_id),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER generation_classes_guard_delete BEFORE DELETE ON generation_classes WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER version_states_guard_insert BEFORE INSERT ON version_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=NEW.teacher_id AND class_generation_id=NEW.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER version_states_guard_update BEFORE UPDATE ON version_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=OLD.teacher_id AND class_generation_id=OLD.class_generation_id)),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=NEW.teacher_id AND class_generation_id=NEW.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER version_states_guard_delete BEFORE DELETE ON version_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=OLD.teacher_id AND class_generation_id=OLD.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER version_rosters_guard_insert BEFORE INSERT ON version_rosters WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=NEW.teacher_id AND class_generation_id=NEW.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER version_rosters_guard_update BEFORE UPDATE ON version_rosters WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=OLD.teacher_id AND class_generation_id=OLD.class_generation_id)),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=NEW.teacher_id AND class_generation_id=NEW.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER version_rosters_guard_delete BEFORE DELETE ON version_rosters WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=OLD.teacher_id AND class_generation_id=OLD.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER projection_states_guard_insert BEFORE INSERT ON projection_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=NEW.teacher_id AND class_generation_id=NEW.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER projection_states_guard_update BEFORE UPDATE ON projection_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=OLD.teacher_id AND class_generation_id=OLD.class_generation_id)),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=NEW.teacher_id AND class_generation_id=NEW.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER projection_states_guard_delete BEFORE DELETE ON projection_states WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=(SELECT candidate_id FROM class_states WHERE teacher_id=OLD.teacher_id AND class_generation_id=OLD.class_generation_id)),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER archive_records_guard_insert BEFORE INSERT ON archive_records WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER archive_records_guard_update BEFORE UPDATE ON archive_records WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.generation_id),'missing')<>'staging' OR COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=NEW.teacher_id AND candidate_id=NEW.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;

CREATE TRIGGER archive_records_guard_delete BEFORE DELETE ON archive_records WHEN COALESCE((SELECT state FROM generation_candidates WHERE teacher_id=OLD.teacher_id AND candidate_id=OLD.generation_id),'missing')<>'staging' BEGIN SELECT RAISE(ABORT,'immutable generation'); END;
