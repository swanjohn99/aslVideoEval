# Assignment replacements and written responses

This document describes the existing implementation. The [application business rules](business-rules.md#assignment-student-lists-and-versions) record the agreed product behavior for changes to assignment versions and their student lists.

This feature belongs to the hosted modular monolith. The assignment policy module owns response eligibility; Classes and Studio consume the same projection. Concrete assignment IDs remain the identities for instructions, media workflows, quiz answers and review sources.

## Allocation and locks

The first accepted nonblank written save, quiz answer, accepted media reservation or timed start records permanent participation and freezes authored content. Offline-only activity and background reads do not qualify. An accept-existing release retains students with eligible participation. A mandatory release moves the requirement to the successor; old responses and evaluations remain historical. Later accept-existing releases never revive participation below that mandatory boundary. Rejoining the same account retains participation; new members receive the active head.

Groups are created lazily. Scheduled replacements take effect at their stored cutover; parent date changes never rewind a completed cutover. One draft or upcoming successor is allowed per group. Release uses the ordinary date validation plus instructional, timing and group revision guards. Creation, release and written operations use actor-scoped durable request receipts.

Teacher content locks and participant response locks are distinct. Starting teacher evaluation freezes the common `submission:<assignment>:<student>` destination across text, quiz and video. Required components must be submitted while the student can still complete them. Expired and mandatory historical submissions can receive partial evaluation. Already acknowledged pending video intents can materialize as history; new final intents against superseded destinations are rejected. Video retention policies continue to apply to bytes.

## Written response interfaces

Student GET/PUT `/api/student/assignments/:id/written-response` reads or saves the private draft. POST the `/submit` suffix to publish a submitted text snapshot to the teacher. Mutations carry `client_request_id`, `content_revision_id`, `expected_draft_revision` and `text`. First nonblank saves establish participation; clearing writing never reverses it. Dirty writing after Submit does not alter the submitted snapshot.

Teacher GET `/api/teacher/assignments/:id/written-responses` lists submitted writing. POST `/api/teacher/written-responses/:responseId/start|save|publish` uses source and feedback revision checks. Feedback stays private until Publish; private notes never enter student projections. Text feedback is stored directly in D1 and uses no video asset or render workflow. Mixed components retain independent feedback publication.

Browser drafts are scoped by account, assignment and instructional revision. Conflict and network errors retain the local value. Download remains available for local writing. Replacement rejection terminates automatic media retries without deleting the retained blob. Membership continues to govern navigation and read access, independently from response permissions.

## Rollout and verification

Apply the replacement migration after the shared-content reset migration on fresh resources and deploy Worker and browser modules together. The old database does not need copying. Existing pre-reset fixtures explicitly exclude both coordinated migrations. Keep the old deployment bindings for rollback; do not downgrade a populated new schema in place.

Run `npm run test:all`, `npm run test:replacements:browser`, `npm run test:library:browser`, `npm run check:media:syntax` and `npm run build:cloudflare` locally. Classes and Studio may coexist; duplicate Classes tabs use their own account-scoped Web Lock.

`onAssignmentReplacementReleased` is intentionally an empty post-commit email extension hook. It performs no external delivery. In-app notices use committed policy state.
