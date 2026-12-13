# Part 3 — Teacher invitation menu and removal-only roster

## Session request

Implement Part 3 described in this file after Part 2 is complete. Read AGENTS.md and run `git pull --ff-only` before local implementation. Read [Part 2](class-invitations-part-2.md) for its completed routes, API contract, and checks. Finish with relevant checks, a reviewed diff, a detailed commit, and a verified push. Record completion and deployment status in this file.

## Goal and dependencies

Teachers copy a class invitation from its three-dot menu and email it themselves. Students use the Part 2 authentication and coupon flow. The student-management editor only removes students.

Part 1 is committed in `42b4fc7`. It added separate invitation-code and class/account-removal tables. Every existing and newly inserted class receives its own code. Part 2 supplies student enrollment and rejects accounts recorded as removed. Inspect the current repository after pulling to confirm both parts are present.

D1 and R2 resources and data are disposable. Reset or replace project resources when that simplifies this implementation. Data preservation and a migration plan are unnecessary. Limit resets to resources related to this project and task.

## Required behavior

- Add **Copy invitation link** to the class three-dot menu. Only the class owner can retrieve the code through teacher tools.
- Copy a complete usable URL. Provide clear success and clipboard-failure feedback using existing UI conventions.
- Teachers can copy the link only after publication is saved and while online with no unconfirmed edits. Students cannot enroll while draft. The same link and existing memberships survive unpublishing and republication.
- Each created, copied, imported, or shared-content-cloned class gets its own link. Reopening the menu returns the same link for that class.
- Teachers send links using their own email. Automatic email delivery is outside the agreed feature.
- The student-management edit item only allows removal. Remove the manual add-by-email UI and close the corresponding direct-add API paths when releasing invitation enrollment.
- Removing a student revokes membership and records the authenticated account against the class atomically. Preserve past submissions. Repeated or concurrent removals must stay consistent.
- The removed account remains blocked from invitation redemption while other students can use the same link with coupon `123`. Historical removals cannot be reconstructed from deleted membership rows.
- Enrollment remains coupon-only. The card option shows “Coming soon.”

## Implementation context

- `classMenuActions` in `web/cloud-portal.js` feeds the teacher class menus. Inspect all menu variants so the new item appears consistently.
- Roster UI is in `web/cloud-portal.html` and `web/cloud-portal.js`. Existing bulk removal is handled in `cloudflare/lms.js`.
- Existing removal physically deletes membership rows, while submissions remain associated with their assignments and participants. Add the removal record in the same operation that revokes access.
- Search current code for every add-by-email API and all callers before removing the path. Resolve integration needs within the agreed invitation-only enrollment flow.
- Use the Part 2 invitation API and destination rather than inventing a second contract.

## Verification and completion

Verify owner and nonowner access, correct links across class creation/copy/import/clone, stable clipboard output, clipboard failure, and draft-link behavior. Exercise removal from the teacher UI and confirm the removed account loses class access, retains its past submissions, and cannot rejoin. A second student must still be able to join with the original link and coupon `123`.

Run the complete teacher-to-student flow through normal browser entry points, including signup/login return and the final class destination. Recheck relevant existing tests and report baseline failures accurately. Part 1 encountered broader rollout/schema fixture failures that also reproduced before its changes.

Release the student enrollment flow and teacher roster changes together. If this session includes an authorized staging deployment, use the existing deployment workflow with `lifecycle_mode=preview` and verify the final remote state is preview with `writes_available=1`. Record the exact deployed commit and verification results. Completing the implementation session includes committing and pushing; record deployment separately if it has not been requested.
