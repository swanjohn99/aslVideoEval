# Scheduling and publication integration verification

Integration of PRs #187, #186 and #185, in that order, on December 1, 2026.
These are agent-observed manual checks, not owner acceptance. Production remains
gated by the exact-release owner record in `../lifecycle-prds/07-acceptance.json`.
No automated suites were run or introduced by the integration work. Existing
coverage files supplied by the PRs were retained.

## Local validation

- Changed JavaScript syntax and `npm run check:media:syntax`: passed.
- `CLIPRESPONSE_MEDIA_V2_ENABLED=1 npm run build:cloudflare`: passed, including
  Slide Recorder TypeScript and Vite. An overlapping initial npm install caused
  missing type definitions; a clean serialized install/build passed.
- All 59 ordered personal migrations applied to empty SQLite with foreign keys
  enabled. Foreign-key check returned no rows; integrity check returned `ok`.
  Effective assignment/lesson, retained-source, target, participation, frozen-
  submission and schedule-conflict views compiled.
- Direct calendar-value inspection: New York spring 2027 gap `02:30` resolves
  to `07:30Z`; fall overlap `01:30` resolves to the earlier `05:30Z`. Shifting
  a 5 PM deadline by a calendar day across DST takes 23/25 elapsed hours.

## Observed staging flows

Normal existing signed-in browser profile; fresh class and content created in
the real UI. No fabricated OAuth sessions or private student responses used.

| Check | Observation |
| --- | --- |
| Scheduled class creation | Default 16 weeks; Dec 1, 2026 through Mar 22, 2027 inclusive at 5 PM New York. Persisted after reload. |
| Optional unit creation | Whole weeks defaults to 2; Mar 7–20, 2027, inclusive at 5 PM. Original creation persisted both dates across reload. |
| Independent unit end | Extending class duration to 17 weeks moved class end to Mar 29; unit stayed Mar 20. |
| Assignment and lesson creation | Created ordinary assignment and lesson through the shared content editor. Required description was supplied before saving. |
| Academic due/grace | Initial no due and zero grace; Mar 13 at 5 PM plus one calendar day saved Mar 14 at 5 PM across spring DST. |
| Mixed descendant Publish | Publishing assignment replaced its selected start with current server instant. Ordinary class Publish preserved that start and future Mar 7 unit start, initialized missing lesson start from future unit, and retained independent unit/lesson drafts. |
| Publish All | Class, unit, lesson and assignment became published; descendant starts remained unchanged, including future unit/lesson starts. |
| Bounds conflict | 20-week unit end beyond class rejected atomically. Refresh retained the entered 20-week value. Found and fixed Classes dropping `conflicting_ids` while Studio preserved them; final named-conflict recheck recorded below. |
| Close and unchanged save | Assignment end became exact server instant; due/grace unchanged. Schedule showed protected closure and stored manual cutoff; unchanged save retained it. |
| Narrow Classes | At 390×844, visible class/unit primary controls wrapped; document width 375 within 390 viewport. Desktop controls also inspected. |
| Maintenance recovery | During redeployment, new work blocked with Retry and explicit notice that recordings/pending commands remain retained. |
| Custom schedule | Changed class deadline from 17:00 to 16:00 without changing its end. Reopened editor offered Keep existing custom schedule and retained the exact 17:00 end on unchanged save. Unit also retained its existing custom end. |
| Open-ended and fractional inputs | Explicit blank assignment due saved null due/cutoff while retaining protected closure history; unit no-end saved null end. Fractional duration 1.5 displayed positive-whole-number validation. |
| Studio layouts | Selected class/unit/assignment controls visible at desktop and 390×844. Narrow document width 375 within 390 viewport; primary actions wrap. Temporary viewport overrides reset. |
| Student future ancestor gate | Separate normally authenticated student joined only this synthetic class (no invitation email). Studio displayed Available starting 03/07/2027 and locked/read-only while unit start was future. Publishing unit now enabled the response flow. |
| Protected accepted cohort | Student submitted synthetic writing and received accepted revision 1. Teacher Close followed by due extension retained closed-submission-cohort read-only historical review; no Resubmit action remained. No response text or account email is recorded here. |
| Offline command retry | DevTools Offline caused Publish to fail and show Retry same command. Restoring No throttling and retrying preserved request ID `eb3f752d-84b3-4f54-b8bf-7da49f999f72`, action, contract and original item/hierarchy revision fences 3/36. Retry succeeded. |
| Exact acknowledgement replay | DevTools Resend of the accepted Publish returned the identical acknowledgement: revision 4, hierarchy revision 38, accepted_at `1796161721791`. |
| Exact Publish/Close instants | Lesson snapshot start `1796161721791` exactly matched Publish acknowledgement; end `1796161796213` exactly matched Close acknowledgement. These are operation instants, not converted calendar dates. |

Synthetic verification entity IDs (no student response content): class
`23de82fa-479c-4742-a50a-bb19cff561e2`, unit
`38b98be8-9b20-494a-8ef1-85b570601d4b`, assignment
`c939b90e-c1e7-4614-baa5-50cd6325b69b`, lesson
`421c2908-8294-469a-bf87-48ab6c8e0fd0`.

Persisted snapshot after Publish All/Close: class start `1796161040946`,
unit and initialized lesson starts `1804399200000`, assignment start and first
publication `1796161015763`; manual assignment end `1796161063361`, academic
due `1804975200000`, grace `1`, `protected_closure=true`. Unit/lesson first
publication matched the class Publish All operation instant `1796161040946`.
These are exact persisted values; the UI summaries display minute precision.

## Deployment evidence

Initial run [46749757559](https://github.com/swanjohn99/aslVideoEval/actions/runs/46749757559)
at commit `129de41`: all 59 migration IDs, foreign keys, projections, guard/
conflict absence and exact deployed first-party artifacts verified. New server
scheduling migration applied successfully. Worker version
`66ba5211-213f-4eaa-ae05-4946fa7afa97`; release
`72b3b5f7a0befa722ddefa97b4453076924d6e90f68c5ab669d981db0bd71e57`;
schema `8cfb367a4c7069cb53714a08`. Final policy `stage=preview`,
`writes_available=1`, both content/submission active. Authenticated capability
page independently confirmed protocol 2, both version-1 contracts active and
that exact release with writes enabled.

Target: Worker `clipresponse-staging`, database
`clipresponse-staging-46c3465e390f2dec04842ff4`
(`3ed72422-476b-4ec5-9a74-1ddf60867ac5`), bucket
`clipresponse-videos-staging-46c3465e390f2dec04842ff4`.
Resources were migrated in place; no reset or object deletion performed.

The conflict-message fix at `177901f` redeployed through
[46751155970](https://github.com/swanjohn99/aslVideoEval/actions/runs/46751155970).
Attempt 1 failed release identity verification during propagation and correctly
left writes blocked. Public Worker/browser manifests subsequently agreed; the
existing job was retried without bypassing verification. Attempt 2 succeeded;
authenticated capabilities confirmed release
`a92c40fa4b914e5404077fa35bdaec72a96f9ccb100578e74e7f5ed68469fdf6`,
both version-1 contracts active and writes enabled. Named-conflict recheck passed:
the rejection identified Independent two week unit and retained edits.

Manual lesson retry exposed an undefined dialog title because the lifecycle
snapshot used raw storage fields rather than resolved shared-content titles.
The final integration fix joins effective lesson/assignment titles while retaining
raw lifecycle state. Both SQL projections compile against the complete schema;
JavaScript syntax and asset rebuild passed. Final release evidence follows.

Title-fix release `d289884effcf9e13d553b592be78455897a0b1af10b31fb040be3a4a4b0c02d6`
at `89849c9` passed run
[46753575755](https://github.com/swanjohn99/aslVideoEval/actions/runs/46753575755),
attempt 2. Final lesson confirmation recheck displayed Schedule: Missing start
lesson. Attempt 1 had failed closed on the immediate identity check; the expected
build ID subsequently matched both public manifests before retrying.

The final narrow Classes pass included an accepted assignment with Create
replacement. The prototype's `flex:1` title rule crowded its name beside that
secondary action. Commit `6748a81` adds a lifecycle-row-only 12rem flex basis,
allowing the replacement action to wrap. Asset/manifest rebuild and whitespace
checks passed. Final preview run:
[46754283570](https://github.com/swanjohn99/aslVideoEval/actions/runs/46754283570).
Its first attempt likewise failed closed during propagation; expected build and
both public manifests agreed before the existing workflow was retried.

## Remaining owner acceptance

The owner acceptance JSON stays pending. The complete PRD 7 matrix (including
two-student cohorts, media recovery/retention, stale-client queues and production
smokes) must not be inferred from these scoped integration observations.
