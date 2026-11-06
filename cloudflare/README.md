# Cloudflare migration (in progress)

The Cloudflare Worker in `cloudflare/worker.js` currently implements account setup, login/logout, password changes, administrator user creation/reset, and the administrator dashboard using D1. The original browser HTML and JavaScript remain unchanged. Teacher/student dashboards, class and assignment APIs, media endpoints, and R2 storage are **not yet ported**; these endpoints return HTTP 501.

## D1 provisioning (required before merging)

1. Create a Cloudflare D1 database, e.g. `npx wrangler d1 create asl-video-eval`.
2. Add the returned database binding to `wrangler.jsonc`:

```json
"d1_databases": [{
  "binding": "DB",
  "database_name": "asl-video-eval",
  "database_id": "YOUR_ACTUAL_D1_DATABASE_ID"
}]
```

3. Apply migrations: `npx wrangler d1 migrations apply asl-video-eval --remote`.
4. Set GitHub secrets `CLOUDFLARE_R2_STORAGE_TOKEN` (general API token) and `CLOUDFLARE_ACCOUNT_ID` before deployment.

**Do not deploy as a replacement for the full localhost application yet.** No Python source has been removed. No videos or account data are migrated from local Python storage. Before production, add rate limiting on login, session management/cleanup, full LMS role APIs, R2 object authorization, and end-to-end tests. The first administrator setup is open to whoever reaches the endpoint first; restrict access until the administrator is created.
