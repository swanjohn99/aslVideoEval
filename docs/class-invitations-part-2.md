# Part 2 — Student enrollment through a class invitation

## Session request

Implement Part 2 described in this file. Read AGENTS.md and run `git pull --ff-only` before local implementation. Finish with relevant checks, a reviewed diff, a detailed commit, and a verified push. Update this file with completion status and any details needed by Part 3.

## Goal and starting point

Students open a class invitation, sign in or create an account, and enter coupon `123` to join the published class.

Part 1 is committed in `42b4fc7` and was pushed to main. It added `class_invitations(class_id, code)` and `class_invitation_removals(class_id, user_id)`. Invitation codes are independent random values. Existing classes receive codes, and a class insert trigger gives later classes codes automatically. Inspect the current schema after pulling because other sessions may have changed it.

D1 and R2 resources and data are disposable. Reset or replace project resources when that simplifies this implementation. Data preservation and a migration plan are unnecessary. Limit resets to resources related to this project and task.

## Required behavior

- A class has one stable reusable invitation link backed by its unique code.
- Signed-out students reach login/signup and return to the same invitation after authentication. Support the existing Google and Microsoft providers.
- Signed-in students go directly to the class enrollment page. Show the class name so they can verify their destination.
- Teachers can copy links only for saved published classes. Previously distributed draft invitations say that the class is not open yet and work after republication. Accepted memberships survive moving to draft and republishing.
- The enrollment page accepts coupon `123` for every class. A wrong code leaves enrollment unchanged. The card option shows “Coming soon” and collects no card details.
- Successful redemption enrolls the authenticated account exactly once. Repeated or concurrent requests must stay consistent.
- An account recorded in `class_invitation_removals` cannot rejoin that class using the invitation. Check the removal record as part of the enrollment write so concurrent removal and redemption cannot restore access.
- An existing member opening the link returns to the class without another coupon submission or duplicate membership.
- New accounts retain the invitation through onboarding and reach enrollment. Successful enrollment confirms the class and leads to its Participating view. Verify class-only navigation, including an empty class and a future class.
- Preserve the existing rules governing content publication and participation dates. Invalid or deleted invitations show a clear unavailable state. Apply existing write availability and authorization rules.

## Implementation context

- Authentication return paths are constrained by `cloudflare/app-auth.js`. Inspect `cloudflare/google-auth.js` and `cloudflare/microsoft-auth.js` for provider round trips.
- New-account routing currently involves `cloudflare/personal-worker.js`, `web/welcome.js`, and `web/account-menu.js`. Preserve the invitation destination through this path.
- Membership and dashboard behavior live in `cloudflare/lms.js`. Publication visibility is defined in `cloudflare/content-access.js`.
- Invitation lookup must be able to identify a class before membership exists. Ordinary student class queries require membership and publication. Return only the information needed for enrollment.
- Class IDs already appear in student URLs and responses. Use the separate invitation code as the invitation credential.
- `web/app.js` may keep the Participating view unfiltered even when a class query parameter exists. Verify the actual landing behavior before promising a direct class destination.
- Keep invitation codes out of ordinary class/dashboard responses.

## Verification and completion

Exercise both authentication providers, signup return, draft then published redemption, wrong and valid coupons, duplicate/concurrent requests, existing membership, invalid/deleted invitations, recorded removal, and post-join navigation. Use meaningful focused API and browser checks through normal entry points.

Part 1's focused Miniflare tests passed. Broader shared-content and lifecycle integration tests had rollout/schema fixture failures that also reproduced on the unchanged baseline. Recheck relevant failures against the current checkout and report any remaining limitation accurately.

Keep Part 2 locally reviewable with test invitation links. Coordinate its deployment with Part 3, which exposes the teacher menu and records real removals. A callable enrollment endpoint is available regardless of whether a menu advertises it. Finish this session at the Part 2 boundary and record the route, API contract, checks, and commit here for the next session.
