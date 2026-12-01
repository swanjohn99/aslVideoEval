import {statement as st,conflict} from './assignment-operations.js';
import {assertContentStatement} from './shared-content.js';

export const databaseClock="CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)";
export async function acceptedBundle(env,assignment,student){
  return st(env,`SELECT r.*,COALESCE(r.source_asset_id,w.asset_id) AS resolved_asset_id
    FROM assignment_submission_heads h JOIN assignment_submission_revisions r
      ON r.assignment_id=h.assignment_id AND r.student_id=h.student_id AND r.generation=h.generation AND r.revision=h.revision
    LEFT JOIN media_workflows w ON w.id=r.workflow_id AND w.generation=r.workflow_generation
    WHERE h.assignment_id=? AND h.student_id=?`,assignment,student).first();
}
// Call in the same transaction as acquiring the shared evaluation lock. Asset
// equality alone cannot detect a text-only resubmission or reusing a recording.
export async function evaluationBundleGuard(env,assignment,student,body){
  const bundle=await acceptedBundle(env,assignment,student);
  if(!bundle||body.expected_bundle_id!==bundle.id)conflict('The submitted assignment changed. Reload it before evaluating.','SOURCE_CHANGED');
  return assertContentStatement(env,`EXISTS(SELECT 1 FROM assignment_submission_heads h
    JOIN assignment_submission_revisions r ON r.assignment_id=h.assignment_id AND r.student_id=h.student_id
      AND r.generation=h.generation AND r.revision=h.revision
    WHERE r.id=? AND h.assignment_id=? AND h.student_id=?)`,[bundle.id,assignment,student]);
}
export async function evaluationWarning(env,assignment){
  return (await st(env,`SELECT closes_at AS cutoff FROM assignments WHERE id=? AND closes_at>${databaseClock}`,assignment).first())?.cutoff??null;
}
