-- PRD 3 remains dormant until the coordinated lifecycle rollout.
CREATE TABLE ordinary_submission_policy(singleton INTEGER PRIMARY KEY CHECK(singleton=1),active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)));
INSERT INTO ordinary_submission_policy VALUES(1,0);
CREATE INDEX submitted_workflow_reference ON assignment_submission_revisions(workflow_id,workflow_generation);
CREATE INDEX submitted_asset_reference ON assignment_submission_revisions(source_asset_id);
