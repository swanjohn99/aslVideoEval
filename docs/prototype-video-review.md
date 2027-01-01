# One-video review on Cloudflare

In GitHub Actions, open **Manual video review** as the repository owner. Choose **Run workflow** from **main**, set **target** to **prototype**, and select **prototype_suite**. Start with **roles**. Keep **continue_on_failure** enabled for independent checks. A delay of 250 ms can make the actions easier to see. The journey, local browser aggregate, and branch override fields apply to isolated runs only.

The review uses the existing deployment. Wait for Deploy isolated prototype to finish first. The trusted main workflow resolves the prototype tip, checks the Classes build banner against that SHA and compares the browser and Worker release IDs. A stale deployment fails the check. No checkout of prototype runs with the login generator's credentials.

Use dedicated synthetic accounts. Generating fresh prototype links replaces outstanding sign-in links. Keep the accounts idle during review and avoid sensitive data in them. Anyone with artifact access can see the browser contents. No login pages or login artifacts are included in the recordings.

| Suite | What to look for |
| --- | --- |
| roles | Teacher and student open Classes in separate sessions. Only the teacher can add classes. |
| classroom | The teacher creates a class, unit and assignment and publishes each. The server readback must show all three published. |
| media | Studio accepts a generated lesson video. The saved asset must return the same bytes through the Worker's media endpoint. |
| library | A new lesson template reappears after reload. |
| offline | Classes reopens offline and sync resumes on reconnect. |
| accessibility | Enter opens the class editor and the axe scan finds no critical violations. This is a limited check. |
| all | All seven checks above, in order, in one video. |

Classroom, media and library use unique disposable titles. Cleanup uses the normal authenticated API after checking the new record ID and title, sends the current revision and verifies removal. Media retirement remains subject to the application's lifecycle. If interrupted before cleanup, check the synthetic teacher's Review entries before retrying. The workflow never resets the account. Student submissions that lock a class, feedback, quizzes, simulated failures and other isolated cases remain separate.

## Evidence

Download the artifact on the run summary within 30 days. Extract it before opening report.html. Select a time link to review a check in review.mp4. Load review.srt for subtitles. The Markdown index records results and time offsets. Visual review still requires a person.

Every target publishes one combined MP4. Temporary captures stay on the runner. The isolated recorder export appears as the final segment. The optional aggregate provides a log, with no extra video per test. If a check fails, review the available footage and missing entries. Setup or encoding failures can leave no playable video.
