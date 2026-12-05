# Classes2 staging activation

This one-time marker requests the staging deployment for the dedicated Classes2 D1 database (c328f590-25c9-4497-9eac-c57f86f40d4f). The regular staging database and media bucket remain unchanged. Only the existing staging teacher identity is allowlisted; the workspace contains synthetic data, not copied classes. Normal future deployments preserve the binding. Do not edit this marker to trigger ordinary deployments; use workflow_dispatch.

The activation script verifies the exact staging account, host, binding, teacher account, schema, and public authentication boundary. It then seeds and verifies through the same Classes2 routes and real isolated D1 storage. A failed first activation closes experimental writes again. No production deployment is requested.

## Deployment repair
Run 47459398330 successfully deployed the Worker and its isolated binding, but post-deploy release verification attempted to fetch authenticated `/classes2.html` anonymously. Add the HTML to the existing shared protected-asset registry, verify its actual SHA-256 from the Worker release endpoint, and preserve the login redirect. This marker requests a corrected staging deployment. Keep all release/schema and maintenance gates intact.

## Explicit Classes2 UI repair deployment

Owner requested staging deployment of merged PR #246 (163d15a). Use the existing staging-only activation trigger for this specific Classes2 repair because the connected GitHub client cannot dispatch workflows directly. Preserve the existing staging preview, isolated database, synthetic workspace and release verification gates. No production deployment or permanent workflow trigger changes are requested.

## Explicit Classes2 save acknowledgment deployment

Owner requested deployment of the server-confirmed save acknowledgment to staging. Use the existing staging-only activation trigger for this explicit release because the GitHub connector does not expose workflow dispatch. Preserve the isolated database, synthetic workspace, preview mode and all release verification gates. No production deployment or permanent trigger changes requested.

## Public testing
Classes2 now exposes the existing synthetic workspace anonymously on the exact staging host. All visitors share it; do not enter real data. Ordinary authentication remains unchanged. This marker requests staging deployment for the public testing change.

## Explicit Classes2 rename-control deployment

Owner requested staging deployment of merged PR #249 (460b37e). Use the existing staging-only activation trigger for this specific Classes2 fix because the connected GitHub client cannot dispatch workflows directly. Preserve the isolated database, public synthetic workspace, preview mode and release verification gates. No production deployment or permanent trigger change is requested.

## Explicit Classes2 publication timestamp deployment

Owner requested staging deployment of merged PR #250 (3f69524). Use the existing staging-only activation trigger because the connected GitHub client cannot dispatch workflows directly. Preserve the isolated synthetic workspace, preview mode and release verification gates. No production deployment or permanent workflow trigger change is requested.
