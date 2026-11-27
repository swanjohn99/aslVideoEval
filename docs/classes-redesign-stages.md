# Classes redesign delivery stages

Reference: the supplied `clipresponse-final-mockup.html`. The prototype describes
interaction and presentation; production permissions and lifecycle rules remain
enforced by the existing modules and API.

## Stage 1: Protect unsaved edits

Inline class and unit names ask before discarding a draft when navigating.
The combined class settings dialog must also ask before Cancel, Close, or Escape
discards changed details, dates, deadline, timezone, retention, added emails, or
roster removals. Staying preserves every field. Reverting all fields avoids a
warning. Successful Save closes directly. Saving blocks dismissal. Reopening
resets the Save button and captures a fresh baseline.

Validation: exercise untouched close, changed close with both confirmation
choices, reverted edits, roster selections, Escape, successful save, and reopen.

## Stage 2: Match the Classes presentation

Compare the actual page against the prototype at desktop and mobile widths.
Implement compact class/unit rows, title sizing, actions, schedule presentation,
expanded hierarchy spacing, and empty states. Preserve independent expansion,
Current + Future defaults, saved filter choices, nested search expansion and
restoration. Verify overflow, keyboard navigation, and accessible control names.

## Stage 3: Complete class, unit, and content workflows

Audit each prototype action against current implementation before editing.
Unify entry points into settings, retain atomic roster/configuration writes and
stale revision rejection, and complete unit scheduling and lesson/assignment
editing. Preserve release gates, immutable submissions, ownership permissions,
and existing media recovery. Surface conflicts without clearing drafts.

## Stage 4: Finish library integration and acceptance

Audit Unit Library composition, automatic child saving, assignment quiz
definitions, pending video recovery, bulk insertion and portable import/export.
Reuse existing library modules and media services. Add migrations only where
the audit establishes a missing persisted capability. Verify account isolation,
concurrent edits, offline recovery, no duplicate uploads, and independent copies
on insertion. Finish with a prototype-to-product checklist and staging browser
acceptance; a merged or deployed PR alone is not evidence of visual parity.

Stages 2–4 remain pending. Stage 1 does not claim full mockup parity.
