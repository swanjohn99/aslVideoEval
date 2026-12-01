# Shared lifecycle backend handoff

Implemented behind `content_lifecycle_policy.active=0`. Neither content nor
ordinary-submission activation is changed. No remote migration, D1 reset,
deployment, or R2 deletion was performed.

## Mutation contract

Teacher-owned GET/POST `/api/content/:kind/:id/lifecycle` supports `class`,
`unit`, `lesson`, and `assignment`. GET returns the item and hierarchy revision.
POST requires `contract_version:1`, `client_request_id`, `expected_revision`,
`expected_hierarchy_revision`, and `action` (`publish`, `draft`, `schedule`,
`close`, or `delete`). `recursive:true` implements Publish All; Delete always
tombstones the complete branch. Other actions do not recurse publication state.

`schedule` accepts date-only `start` and `end` for ordinary content, and `start`,
`due`, `grace_days` for assignments. Null dates mean unbounded. Classes also
accept `timezone` and `deadline_time` (HH:MM). An unconfigured class must supply
both settings. Deadline preference changes alone do not recalculate existing
assignment cutoffs. Explicit due/grace edits do, including when combined with
a start move. Replacing an elapsed cutoff freezes the previous cohort before
advancing the assignment window generation.

Initial replacement publication also requires
`replacement_policies:{[assignmentId]:{policy,expected_group_revision}}`, where
policy is `accept_existing` or `require_updated`. Publish All preflights those
policies and pending teacher media before writing anything.

Actor-scoped hashes bind request ID, target, action, revisions, and action data.
Exact retries return the persisted acknowledgement before checking current
revisions. Reusing an ID with different data fails. Acknowledgements contain
the actual resulting target/hierarchy revisions and accepted timestamp, read
inside the mutation batch after revision triggers. Close on an elapsed own end
records a no-op receipt with the original end. Schedule conflicts identify
affected IDs; concurrent D1 fence failures return `LIFECYCLE_CONFLICT`.

## Scheduling and database enforcement

Apply `9999_zzzzzzzzzzzz_shared_lifecycle_backend.sql` after the foundation.
It preserves inactive legacy validation and adds a final-graph conflict view,
class-scoped validation guards, immediate active-mode insert/update validation,
creation defaults, participation fences, and physical-delete protection.

The service asserts target and hierarchy revisions, inserts one class guard,
writes final values, removes/validates that guard, and stores the receipt in a
single D1 batch. It never widens dates temporarily. Ordinary writes without a
guard validate immediately. The transaction relies on the documented
[D1 batch rollback contract](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch).

Parent start changes shift descendant starts and scheduled leaf ends/due dates
by class-local calendar days. Units track class ends; their duration is not
preserved. Infinite ends stay null. Without a prior parent start, explicit child
dates remain unchanged and missing inherited starts are initialized. Manual
ends remain absolute, including across timezone changes. Timezone rebasing
preserves local wall time and milliseconds rather than rounding first-publish
timestamps to a date. Invalid final schedules reject the entire action.

## Access and legacy writers

The existing shared-content SQL resolver now supplies request-scoped
publication projections for classes, units, lessons, and assignments. Both
authored reads and physical-table authorization subqueries use the same policy.
Owners retain management access; student reads require membership and every
ancestor published and not deleted. Class archive/breadcrumb preferences remain
independent. This covers dashboard/Studio projections, saved online URLs,
quiz/writing routes, media, thumbnails, rich attachments, grants, and exports
that use these shared queries.

Published ordinary lessons remain readable outside their windows. Comments and
comment uploads have separate D1 participation checks, including all ancestor
starts and ends. Assignment participation/evaluation uses only its stored end
after activation; inactive mode keeps the legacy class cap. Existing SQL fences
are normalized at the request SQL boundary as well as the JavaScript policy.

Active legacy schedule, release, timezone/configuration, state-save, and academic
delete requests are fenced to the new contract. Metadata-only rename, retention,
archive and breadcrumb preferences still work. New creation/copy/import/library
placements start draft; unit and lesson creation inherits stored parent ends.
Lesson-list omission cannot delete or hide active content: use lifecycle Delete.
Deleted content retains rows, history, feedback, foreign keys, and media locks.
Cleanup resolves references without request-scoped student filters, so drafting
or deleting one branch cannot hide another consumer from physical-byte cleanup.

## Validation and remaining work

No automated suites were added or run. Source review, JavaScript syntax checks,
an in-memory personal Worker bundle, and the existing asset-build script passed.
The full personal migration chain applied to empty SQLite; foreign_key_check
returned no violations. EXPLAIN compiled changed-table insert/update trigger
programs, publication projections, and representative mutation fences. This
validates SQL compilation, not deployed D1 behavior or manual acceptance.

Manual acceptance remains the PRD's checklist, especially DST moves, retries
after later edits, shared media after deletion, all saved URL paths, and races
between participation and drafting/closure. Keep activation off until PR 7.
Next is PR 3's immutable ordinary-submission acceptance. PR 4 must complete
quiz acceptance, student-scoped historical corrections, evaluation/reset
reconciliation, and closure review rights. This backend supplies cohort capture,
window generations, scheduled materialization, and frozen-head/write fences;
these do not replace those later submission and review contracts.
