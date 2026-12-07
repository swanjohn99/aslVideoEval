# Application business rules

This file records agreed product behavior across ClipResponse. It applies wherever the app offers the related workflow. This is the canonical, technology- and implementation-independent record of how ClipResponse must operate. Record agreed business rules here as they are established or changed. Describe required behavior, permissions, constraints, and outcomes, not database schemas, storage technologies, APIs, frameworks, or implementation algorithms. Implementation specifications describe how that behavior is delivered and must conform to these rules.

## Conflicting edits and recovery

- Explain the expected editing workflow clearly, including saving before switching devices and avoiding overlapping unsaved edits.
- When conflicting edits occur, explain what happened, preserve the local draft, and provide the information needed for the user to compare and fix the work manually. The user may need to repeat edits as part of recovery.
- Prefer straightforward conflict detection and manual recovery. Automatic merging and repair of overlapping edits are outside the current scope. Continue to enforce access rules and protect accepted student work.

## Student visibility and participation

- **Publication controls visibility.** A student with class access can see published material when all its parents are published. A draft item and the material under it stay hidden. Published material stays visible before its participation window opens and after it closes.
- Publishing a class, unit, lesson, or assignment initializes its start to the actual publication date and time only if no start is already set. Preserve existing starts, including future scheduled starts and starts retained through Draft and republish. Publish All applies the same rule to the nodes it publishes. Date-only displays do not discard the underlying time. Parent publication and participation restrictions still apply.
- **Timing controls participation.** Use the assignment's effective schedule and the student's eligibility to decide when they can start an attempt or submit. Participation opens on schedule. New participation closes at the effective cutoff, including applicable grace or an individual extension. An upload for a submission already accepted can finish afterward.
- Interpret schedule dates and times in the class's time zone. Preserve deliberate manual closures when other schedule details change.
- When a class's time zone changes, future scheduled dates and times keep their local calendar date and clock time in the new zone. A deadline of Friday at 5 p.m. New York time becomes Friday at 5 p.m. Chicago time. A manual closure keeps its original instant.
- Changing the class's default deadline hour leaves existing assignment deadlines in place. Newly scheduled assignments use the new default. Teachers can change an existing assignment's deadline individually.
- Keep teacher notes and answer keys private. Check access to protected attachments separately.
- Check current access when a student requests class material online. A class hide or enrollment removal takes effect on that check.

## Assignment student lists and versions

- The first version of an assignment starts with its class's student list. Teachers can edit who is eligible to submit for each version, so they can assign work to a subset of the class.
- Every student with class access can read all published assignment versions, regardless of the submission lists. To start an attempt or submit, the student must have class access, be on the version's submission list, and be within that published version's participation window.
- Once a student has started working on a version, protect the content they were given. When the teacher edits protected content, explain that students have started and carry the changes into a replacement for the students who still need to submit.
- Teachers cannot delete a locked assignment. Preserve the assignment and its student work.
- Deleting a parent removes every unlocked descendant that is outside a protected branch. Keep each locked assignment in its original location and retain every ancestor needed to reach it. A parent with a locked descendant stays in the tree, while its other unprotected branches are deleted. Preserve the retained ancestors' identities, access rules, and schedules.
- Creating a replacement automatically closes the previous version to new submissions. Keep only students with an accepted submission for that version on its student list. Keep their submissions and feedback with the version they used.
- Start the replacement with the previous version's submission list as it stood before closure. Exclude students who already submitted an earlier version. This preserves any subset of the class the teacher chose. A draft replacement becomes available to students under the usual publication and participation rules.
- To require another submission from a student who already submitted, the teacher explicitly adds that student to the replacement's list and emails them about the new requirement. The edit flow explains these steps, and the student's earlier work stays with the original version.

## Class archives and student history

- An ended class stays available to authorized readers and becomes read-only for teacher edits, except that teachers can still delete the ended class (subject to protected assignment rules) or copy it. A previously scheduled assignment can open for participation after the class ends. Eligible students can work through that assignment's own cutoff.
- Teachers can find archived classes by title before opening their contents.
- Archive search follows the existing Classes search behavior and presentation, consistent with the similar search in Library. Results show the full class row, which already includes its dates.
- Keep accepted student work attached to the original assignment version, including when the teacher later publishes a replacement. Let eligible students reopen the instructions for that version.
- Students can view previously downloaded class material offline until they reconnect. Recheck access on reconnect. When enrollment is removed, students keep access to their own submissions and returned feedback. Class material requires current access.

## Teacher saves

- Teachers' changes save automatically per class when an action is completed (such as applying an editor change, toggling favorite, publishing/unpublishing, reordering, copying, or confirming deletion), rather than mid-typing. If offline or a save fails, unsaved changes remain preserved locally for that class until saved (automatically on reconnect or via **Save changes**) and can be discarded before saving. Deleting an unsaved new class discards it locally; confirming deletion of a saved class removes it (subject to protected assignment rules).
- Manual and automatic refresh check for newer saved work and applicable access changes. Apply updates to clean classes and preserve unsaved drafts on dirty classes.
- Allow workspace editing in only one tab per browser profile. Other tabs, including comparison views, are read-only.
- Across browsers or devices, compare the class draft's saved version with the current saved version when saving that class. If they match, save normally. On a mismatch, block that class's save, stop automatic saving for that class, and preserve its editor contents for ordinary copying between windows or tabs. Provide **Discard local changes and load latest** per class, loading successfully before discarding. Do not provide a special merge interface, silently overwrite newer work, or automatically retry against a newer version.
- Preserve accepted student work and protected assignment versions when saving teacher changes. For Classes2, a retry of a class's latest accepted save returns success without changing saved work. If a later save has replaced it, report a conflict and preserve the draft; confirming the outcome of older saves is outside the current scope.
- In Studio view, teachers see published and ended (inactive) classes; draft items remain hidden.

## Instructional content and assessment

- A lesson provides instructional video and/or formatted text. An assignment specializes the same instructional content with an assessment and submission schedule.
- An assignment is either a video quiz with timestamped questions, or a submission assignment with response requirements; it cannot have both assessment definitions. Submission requirements may permit video, written work, or both. Continuous and timed video recording are independently configurable and do not apply to written-only responses.
- Correct quiz answers and private evaluation material must not be included in student-facing instructional content before authorized release. Student responses, attempts, and evaluations are separate from the editable definition and remain attached to their accepted definition version.
- Formatted text includes references to embedded images, videos and attachments. Files are independently authorized; references alone do not grant access.

## Student responses and submission

- Written response drafts remain local on the student's device until the student explicitly submits the written response. Video responses are submitted directly when the student saves or uploads a video. On assignments that include both video and written responses, video and written work are submitted independently.
- While an assignment is open and not locked by teacher evaluation, students can edit and resubmit their work, including from another device starting from their last accepted submission.
- Interacting with an assignment response—clicking into the written response, starting a recording, saving or uploading a video, answering a quiz checkpoint, or starting a timed attempt—records that the student has started working on that assignment version so its content is protected.
- Starting a timed evaluation requires being online so the timer and attempt limit are enforced. Ordinary assignments and video quizzes may be worked on offline; if the teacher updates the assignment before the student reconnects, preserve the student's local draft so they can review and copy their work into the updated version.
- Video quizzes follow an Edpuzzle-style checkpoint flow: playback pauses at each checkpoint until the student submits an answer for that checkpoint, which locks that checkpoint answer and unlocks the next section of the video.

## Lesson discussions and comment privacy

- Lesson discussions do not have multi-level student reply threads. Clicking reply on a comment only positions the student's new comment at that timestamp/spot.
- Only teacher replies are attached to a student's comment.
- In public lesson discussions, all enrolled students and the teacher see class-wide teacher comments, all students' comments, and attached teacher replies. In private lesson discussions, students see class-wide teacher comments plus only their own comments and the teacher's attached replies, while the teacher sees all comments and replies. Toggling a lesson between public and private changes visibility without losing existing comments.

## Class invitations and enrollment

- Each saved class has one stable, unique invitation link backed by an independent invitation code. Copied classes receive their own distinct invitation links.
- Invitation links use the active site origin and must not hardcode a specific host or worker URL.
- Only the class owner can retrieve a class's invitation link through teacher tools. Teachers can copy the link while a class is a draft and share it directly; enrollment opens once the class is published, and the same link continues to work.
- Students join a published class by opening its invitation link, signing in (or completing onboarding), and completing enrollment. Repeated or concurrent enrollment attempts enroll the account at most once, and existing members return directly to the class.
- Class rows display the current number of students who have accepted the invitation, and teachers manage class access from a removal-only student list (no manual add-by-email).
- Removing a student revokes class access and prevents that account from rejoining via the class's invitation link while preserving their past submissions and feedback. Other students can still join using the same invitation link.

## Release updates and browser reloads

- Whenever a new release is deployed, all open browser windows detect the release change and reload automatically so users do not continue executing stale browser code.
- Mutating requests sent from a stale browser release are rejected by the server so outdated browser code cannot write to a newer deployment.
- When browser HTML/JavaScript code changes, pending outbound payloads that have not been saved to the server are discarded and reprocessed with the new code before sending, while preserving the user's underlying local work.
- Offline workspaces continue operating locally while offline and check for release updates upon reconnecting.
