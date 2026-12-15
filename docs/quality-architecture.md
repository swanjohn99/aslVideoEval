# Module boundaries and injected dependencies

Assignment G, refs #407. Starting revision: `5d33fd9e28bc82ed1f892ddbe25d31d49a174462`.

Run `node scripts/quality/architecture.mjs BASE` and `node --test tests/quality-architecture.test.js`. Dependency-cruiser **17.4.3**, already locked in the root package, scans `web`, `cloudflare`, and `shared`. The starting tree contains **210 scanned modules, zero findings**, with the candidate rules. A local base-and-candidate scan takes approximately two seconds; the eight scanner fixtures took 55 seconds under concurrent integration load. No observed false positives in this baseline.

The runner extracts the base revision to a disposable directory and uses the candidate's config, scanner executable and node_modules for both scans. It compares individual rule/from/to edges, including unchanged modules. Renames reported by Git map old paths to new paths before comparison. Line numbers and aggregate counts do not define identity. A removed edge cannot offset another introduced edge. Once an edge is removed in the selected base, introducing it again fails. Git rename similarity is heuristic: unrecognized renames are treated as new paths and therefore conservatively checked as new findings.

Blocking findings are cycles, shared-to-runtime imports, browser-to-Worker imports, Worker-to-browser imports, external imports of private Classes views, existing suffix-based view-to-service imports, unresolved imports, and transitive view/domain access to the concrete infrastructure inventory in the runner. Worker-to-browser edges fail even if present at the base: there are zero exceptions. Config severities remain `warn` so dependency-cruiser emits complete JSON; the wrapper enforces findings and distinguishes scan failure (exit 2) from violations (exit 1). Empty scanner output is an error. No baseline file is stored or regenerated.

The demonstrated filename bypass is a view importing `format.js`, which imports `preview.js`. Neither target matches the previous service suffix rule. Reachability to explicitly inventoried I/O entry points now catches that dependency. Dependency injection passes. The inventory deliberately records actual infrastructure rather than assuming every helper name implies I/O. Existing shared/view ESLint global restrictions still prohibit direct browser I/O. This is a module graph check, not whole-program effect analysis: arbitrary new infrastructure entry points need inventory review, and aliases of ambient globals remain a lint-review concern. No application runtime behavior changes.

## Public entry points

- `shared/lifecycle-contracts.js`, `shared/media-fingerprint.js`, and the runtime-neutral modules under `shared/classes-data/` provide shared domain contracts; they cannot depend on runtime implementations.
- `web/classes-data/views/controls.js` is the public Classes view helper available outside Classes. Other `web/classes-data/views/*` modules are private to Classes.
- Classes controllers and adapters are browser orchestration entry points; views receive their services through parameters. `infrastructure` in the runner lists concrete storage, transport, controller and synchronization entry points, including `preview.js`.
- `cloudflare/personal-worker.js` is the Worker entry point. Browser modules cannot import Worker modules, and Workers cannot import browser code.

Scope exclusions inherit dependency-cruiser's existing generated/vendor/build/coverage exclusions and do-not-follow node_modules setting. Other directories (extension, slide-recorder, scripts, tests) are outside this production architecture graph. Fixture tests invoke the actual scanner on disposable source trees. Neither suspected dead code nor production modules are deleted.

Integration owner must expose the focused architecture command, invoke it once in the aggregate quality command, and add the fixture test to the acceptance baseline. Existing `scripts/quality.mjs` architecture scanning should be replaced by this runner to avoid scanning twice. Enforcement configuration changes require explicit review.
