# Classes2 staging activation

This one-time marker requests the staging deployment for the dedicated Classes2 D1 database (c328f590-25c9-4497-9eac-c57f86f40d4f). The regular staging database and media bucket remain unchanged. Only the existing staging teacher identity is allowlisted; the workspace contains synthetic data, not copied classes. Normal future deployments preserve the binding. Do not edit this marker to trigger ordinary deployments; use workflow_dispatch.

The activation script verifies the exact staging account, host, binding, teacher account, schema, and public authentication boundary. It then seeds and verifies through the same Classes2 routes and real isolated D1 storage. A failed first activation closes experimental writes again. No production deployment is requested.
