-- Submission history permanently protects assignments and their ancestor branches.
ALTER TABLE assignments ADD COLUMN has_submissions INTEGER NOT NULL DEFAULT 0;
UPDATE assignments SET has_submissions=1 WHERE id IN (SELECT assignment_id FROM submissions);
CREATE TRIGGER protect_assignment_on_submission AFTER INSERT ON submissions
BEGIN
 UPDATE assignments SET has_submissions=1 WHERE id=NEW.assignment_id;
END;
CREATE TRIGGER prevent_protected_assignment_delete BEFORE DELETE ON assignments
WHEN OLD.has_submissions=1
BEGIN SELECT RAISE(ABORT,'Cannot delete: student submissions have existed'); END;
CREATE TRIGGER prevent_protected_unit_delete BEFORE DELETE ON units
WHEN EXISTS (SELECT 1 FROM assignments WHERE unit_id=OLD.id AND has_submissions=1)
BEGIN SELECT RAISE(ABORT,'Cannot delete: student submissions have existed'); END;
CREATE TRIGGER prevent_protected_class_delete BEFORE DELETE ON classes
WHEN EXISTS (SELECT 1 FROM units u JOIN assignments a ON a.unit_id=u.id WHERE u.class_id=OLD.id AND a.has_submissions=1)
BEGIN SELECT RAISE(ABORT,'Cannot delete: student submissions have existed'); END;
