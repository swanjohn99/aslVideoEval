# Shared application authentication gateway

The main ClipResponse Worker is the only public entry point for hosted apps at
`https://lms.visiblyed.com/<app>/`. The app code can live in a completely different
repository and deploy as a separate Cloudflare Worker.

## How it works

- The platform keeps the existing Google OAuth and `still_session` D1 session.
- `/recorder` and descendants are intercepted *before* static assets.
- Unauthenticated GETs are redirected to `/login?next=/recorder`; other requests
  return 401. A signed-in user with no entitlement gets 403.
- `app_grants` provides application-level `member`, `admin`, or `blocked`
  overrides. Recorder currently defaults to `member` for any signed-in user.
  Grant an exception using D1 SQL after applying migration 0007.
- A Cloudflare **Service Binding** named `RECORDER` forwards the original
  request to the separately deployed Worker; the browser stays on one origin.
- The platform removes the original session cookie and authorization header,
  and attaches HMAC-SHA256 signed `x-platform-assertion` and
  `x-platform-signature` headers. Claim contains sub/email/name/app/role,
  request method, path, and millisecond timestamp (30-second validity).
- Each child Worker MUST verify both headers using the shared secret. Do not
  grant access based on unauthenticated request headers, host, or URL alone.
  An app with public `workers.dev` enabled is safe only if it also rejects
  missing/invalid assertions on *all* private API and asset routes.
- `GET /api/auth/apps` returns the current user's effective app roles.

## Configuration (each environment separately)

1. Deploy the recorder repo as a Worker, e.g. `clipresponse-recorder-staging`.
   Ensure it supports the `/recorder` prefix and validates assertions.
2. Add GitHub Actions environment variable `RECORDER_WORKER_NAME` to this
   main repository, set to the actual recorder Worker name. The workflow adds
   `services: [{binding: "RECORDER", service: "..."}]` to its generated config.
   Omit it until the child Worker is ready; protected route returns 503.
3. Generate a random signing secret with at least 32 characters (prefer 32 random
   bytes encoded as hex). Set the *same* `APP_GATEWAY_SECRET` Worker secret on
   the platform Worker and the matching child Worker, separately for staging
   and production. Never commit it. Configure this via the Cloudflare dashboard
   or CI secret upload. Rotate both together.
4. Apply `migrations-personal/0007_app_grants.sql` via the usual deployment.
5. Register the matching Google redirect URI for the **main origin only**:
   `https://lms.visiblyed.com/api/auth/google/callback`. Child apps do not
   need their own OAuth client.
6. Test unsigned direct child URLs (401), signed-in main `/recorder` (200),
   anonymous main `/recorder` (login redirect), and blocked grants (403).

Example authorization override:

```sql
INSERT INTO app_grants(user_id,app_id,role) VALUES('USER_UUID','recorder','blocked')
ON CONFLICT(user_id,app_id) DO UPDATE SET role=excluded.role;
```

To register another app, add it to `applications` in
`cloudflare/app-auth.js`, bind its private Worker service and choose a policy.
The platform owns identity and coarse app entitlement; each app still enforces
its own per-resource permissions such as recording ownership.

### Child Worker verifier

Copy the exported `verifyAssertion` logic from `cloudflare/app-auth.js`
(or publish it as a shared versioned package). For each incoming request:

```js
const principal = await verifyAssertion(
  env.APP_GATEWAY_SECRET,
  request.headers.get('x-platform-assertion'),
  request.headers.get('x-platform-signature'),
  request,
  'recorder'
);
if (!principal) return Response.json({error: 'Unauthorized'}, {status: 401});
// principal.sub is the stable D1 user ID; principal.role is member/admin.
```

Don't put the signing key in a browser bundle. The provided verifier is server-only.
