# Prototype sign-in artifact

Confirmed requirement: implementation conversation, December 19, 2026. The
owner explicitly requested four persistent prototype users (one initially in
Teaching, three initially in Participating), encrypted standalone HTML without
ZIP, 180-day sessions, and an owner-only Actions workflow to regenerate links.
This replaces the prototype's Google-only setup requirement; other environments
retain their existing authentication and session durations.

## Scenario agreement

The implementation request approves the preceding sign-in proposal: encrypted
local HTML, four separate Chrome profiles, short-lived single-use links and
normal persistent server sessions. The extended acceptance matrix below was
sent to the owner for explicit confirmation before application implementation.
Status: awaiting the response to the scenario confirmation question.

| Scenario / failure risk | Expected outcome | Evidence / mandatory selection |
| --- | --- | --- |
| Four accounts and repeat generation | Stable IDs and work; initialize one Teaching and three Participating only on creation | D1 integration under `tests/functional-authorization/`; Functional policies and coverage |
| Valid link and browser confirmation | One ordinary Secure/HttpOnly cookie; exact 180-day server/cookie lifetime; normal logout and isolation | `tests/red-green/prototype-login-links.test.js`; mandatory red-green and browser regression discovery |
| Expiry, replay, parallel exchange and regeneration | Ten-minute expiry; consume once atomically; obsolete unused links rejected; existing sessions preserved | D1 integration / controlled clocks; Functional policies and coverage |
| Wrong passphrase or modified ciphertext | No links appear; retry remains available; no network requests during unlock | Native Chromium offline artifact test; Studio browser job |
| Owner/main restriction and missing credentials | Reject before D1 mutation or artifact publication; serialize regenerations | Standalone workflow/tool fixtures; Static analysis fixtures |
| Wrong host, disabled flag, staging, production and cross-origin POST | No session issued; unchanged OAuth behavior | D1/Worker integration; Functional policies and coverage |
| Chrome profiles and token-bearing navigation | Fragment token removed from address bar; explicit confirmation; profiles have independent sessions | Native Chromium journey; Studio browser job |

## Design and tradeoffs

Reuse `users`, `sessions` and `sessionCookie`; no global teacher/student roles
are introduced. Class ownership and enrollment retain their current meaning.
Initialize account view preferences without overwriting later owner choices.
One new four-row credential table is justified by server-side token lookup,
atomic single-use consumption and expiration; existing OAuth states and email
reset/verification tokens have different purposes and must not be overloaded.

The main-owned manual workflow uses the main-only prototype GitHub environment.
It checks the actual repository owner, event and ref, verifies the dedicated
Cloudflare identity before any D1 write, and does not check out experimental
source. All four unused links rotate in one D1 batch, preserving users/work and
existing sessions. Account/token writes are parameterized and transactional.

The public artifact contains authenticated ciphertext only. Use built-in Web
Crypto AES-GCM and PBKDF2-HMAC-SHA-256 with 600,000 iterations, random salt and
nonce. The passphrase lives in a protected environment secret and is never
embedded in HTML, logs, command arguments or workflow outputs. HTML/client assets
are embedded at generation so opening the downloaded file needs no external
scripts or network connection. A person with both file and passphrase can use
an unused, unexpired link; clearing cookies or logout ends browser access sooner
than 180 days. Artifact expiration and session expiration are independent.

Token links use the exact prototype origin and URL fragment, rather than query
parameters. The prototype page removes the fragment before making any request
with a credential, and POSTs it only after an explicit sign-in click. Server
validation checks deployment origin/flag, same-origin request, token syntax,
expiration and atomic consumption. No URL parameter chooses an arbitrary user.

## Setup and acceptance

After review/merge, set a long private `PROTOTYPE_LOGIN_ARTIFACT_PASSPHRASE` in
the prototype GitHub environment and the dedicated `CLOUDFLARE_API_TOKEN`.
Do not paste either value into chat. Run **Generate prototype sign-in links**
from main; open `prototype-logins.html`, unlock it and use each account in its
own Chrome profile. Bookmark the ordinary prototype homepage in those profiles.
Rerun the workflow if unused links expire. Generation does not extend cookies
until the new link is opened. No Google OAuth client is required in link mode.

Code completion, hosted acceptance, deployment and owner live sign-in remain
separate evidence. The workflow must first exist on reviewed main. No existing
account data reset or credential disclosure is authorized by this feature.
