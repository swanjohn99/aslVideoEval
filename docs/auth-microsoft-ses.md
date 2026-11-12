# Microsoft sign-in and SES magic links (scaffold)

The existing Google sign-in remains enabled. All three providers ultimately use the same users, sessions, and authorization gateway. These additions are **opt-in** and are disabled until their configuration is supplied.

## Microsoft Entra ID

1. Register a web application in Microsoft Entra admin center. The app needs the authorization-code flow for web redirects.
2. Add **both** redirect URIs to the registration:
   - `https://clipresponse-staging.michelle-boruah.workers.dev/api/auth/microsoft/callback`
   - `https://lms.visiblyed.com/api/auth/microsoft/callback`
3. Grant `openid profile email`. Configure tenant support (`organizations` by default; `common` for personal Microsoft accounts as well). Configure client ID, tenant selection, and client secret in GitHub.
4. This scaffold deliberately rejects **cross-provider email collisions** instead of silently linking Microsoft identities to existing Google accounts. A deliberate account-linking flow should be implemented before rollout to existing users.

Microsoft identity is based on the signed issuer and subject, **not** on an email address. Verify the identity-domain trust policy and onboarding flow before accepting college-wide enrollments.

## Amazon SES

1. Verify the sender email or domain in Amazon SES **in the chosen AWS region**.
2. Move the AWS SES account out of sandbox before emailing arbitrary students. While in sandbox, SES restricts recipients to verified identities.
3. Create an IAM principal with minimum `ses:SendEmail` permissions for the verified sender. Do not use root credentials.
4. Set `SES_FROM_EMAIL`, `AWS_SES_REGION`, `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY` through GitHub environments. The Worker signs requests to SES v2 using SigV4.
5. Use AWS monitoring/bounce handling and test real message delivery before launch.

Magic tokens are random, stored in D1 only as SHA-256 hashes, expire in 10 minutes, and are consumed atomically once. The implementation rate limits requests by IP and email.

The verification URL displays a confirmation page. A user-initiated POST consumes the token, so ordinary email link scanners do not consume it just by fetching the link. Complete security and integration testing before a public launch.

## GitHub environments

Run `scripts/setup-auth-github.ps1` from Windows PowerShell after `gh auth login`. It updates `staging` and `production` with separate environment-level configuration. The deployment workflows pass public variables to `scripts/prepare-cloudflare-config.mjs` and upload private values to Cloudflare Worker secrets.

Neither Microsoft nor SES credentials belong in `wrangler.jsonc` or Git commits. GitHub Actions settings become available to the Worker only after a deployment.

## Routes

- `GET /api/auth/microsoft/start`
- `GET /api/auth/microsoft/callback`
- `POST /api/auth/magic/request` (JSON `{ "email": "student@example.edu" }`)
- `GET /api/auth/magic/verify?token=...` shows confirmation; `POST /api/auth/magic/verify` consumes the token
- `GET /api/auth/status` adds `microsoft_configured` and `magic_configured`

The script does not create an Entra app registration, SES identity, or IAM principal.
