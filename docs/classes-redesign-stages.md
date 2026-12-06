# Classes redesign delivery stages

## Current data-structure rebuild scope

The current Classes2 local-first implementation is documented in [classes2-workspace-versioning-migration.md](classes2-workspace-versioning-migration.md) and [classes2-local-first-startup.md](classes2-local-first-startup.md). The earlier stages below describe prior UI work.

The current Classes data-structure rebuild preserves the existing UI and workflow. Use the current application as the reference for screens, controls, search results, navigation, and user actions. Change the underlying representation, storage, retrieval, and reconciliation behind those interactions. Previously discussed UI or workflow additions remain deferred for this rebuild. Earlier UI redesign stages below describe their own work.

Validate the database approach first. Defer assignment-type details, including quiz behavior and timed-assignment rules, until the database results are accepted. Use a basic assignment model and synthetic student activity to evaluate storage, reads, saves, and preservation of accepted work. Record those limits when interpreting the results. Database acceptance is a separate milestone before full assignment behavior is implemented.

The owner will evaluate the existing interface backed by the new data structures and inspect database behavior before setting performance targets. Collect measurements for that evaluation. Split workspace and archive documents when they outgrow their storage limits, preserving access to their contents.

## PR 201 follow-up: visible shared outline

PR 201 delivered organizer preferences and sort controls but retained the old
teacher layout. The follow-up applies shared row presentation to teacher and
student browsers: aligned end/status cells, compact expanded parents, a single
complete action menu, contextual creation, and class expansion without a separate focus mode. Student workspace checkboxes remain visible and personal metadata
remains available in the full menu. Display sorting also covers teacher mixed
content without writing authored order or detaching replacement chains.

The presentation adapter moves existing command elements rather than cloning
handlers or replacing server protocols. Lifecycle controls expose an opt-in
compact presentation; other consumers keep their default presentation. Empty
legacy lifecycle wrappers are removed to avoid triggering conflicting layout
selectors. The Classes stylesheet URL changes to invalidate old cached styling.

Acceptance includes real Chrome teacher creation, tag editing, lifecycle menu
discoverability, expansion/focus, student picker membership and failure handling,
plus screenshots at 1360, 375, and 320 pixels. Backend preference authorization
and replacement tests retain their existing assertions. Dependency-injection
tests seed the complete current schema instead of relying on legacy archival
migration side effects. Generated screenshots and logs remain ignored.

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

## Hierarchy rebuild review

The follow-up rebuild replaces class row markup with a title and explicit pencil,
one period button, deadline and student buttons, Edit, +Unit and More options.
Expanded classes reveal units directly. Unit rows provide Edit and separate
creation/library menus for assignments and lessons. Unit Edit combines title and
release date through the existing unit PATCH API. Roster removals use Remove/Undo.
The old compact override block is deleted; `classes-workspace.css` owns the new
hierarchy presentation. Shared content/media editor styles remain in their
existing modules.

Browser acceptance covers populated, expanded classes and a long scheduled name
at 1360, 375 and 320 pixels, explicit rename discard protection, settings discard,
and existing recording/upload/library/lock flows. Local screenshots are produced
under ignored `test-results/classes-*.png` for review.

Deliberate differences requiring further parity work: content editors retain
their existing rich media interfaces and inline editing; the prototype uses a
simplified modal placeholder. Class creation retains the existing production
form. Library selection uses existing production library screens, not prototype
sample data. Unit editing uses the current server concurrency rules. This
rebuild is not proof that stages 3–4 or all original technical requirements are
complete. Deployment and live staging acceptance remain separate steps.
