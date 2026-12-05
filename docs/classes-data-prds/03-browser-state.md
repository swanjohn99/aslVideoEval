# PR 4 Local workspace and existing UI adapter

## Outcome and ownership

Own web/classes-data/ and tests/classes-data/browser/. Depend on PR 1 and injected transport/storage/lock doubles. PR 7 alone wires the adapter into existing startup and web/cloud-portal.js. Preserve the current rows, search, dates, menus, dialogs, navigation and explicit Save actions.

## Local durability and saves

Use a distinct IndexedDB database scoped by environment, origin, authenticated account, fixture identity and schema. Store server_base, working, journal, outbox, archive_cache and meta. Atomically update working state, journal, local generation and dirty flag. Never overwrite dirty state on hydration or freshness checks.

The local journal supports recovery and explanations. The server receives a frozen complete logical snapshot via descriptors and chunks. Existing explicit editor saves flush that snapshot and retain their success meaning. Ordinary navigation and editing between saves stay local. A new global Save Workspace toolbar is outside scope.

On quota error retain the last durable state and show the existing error treatment. An offline local save reports pending state instead of claiming server success. Do not persist account data in another account's namespace or place private JSON in URLs.

Freeze save_id, hash, base/reviewed revision, descriptors and actions atomically in outbox. Disable mutations for that generation while keeping navigation available. Stage missing chunks and finalize. Unknown outcome queries the same receipt before retrying the same bytes. A rejected comparison-confirmed edit creates a NEW save command because reviewed_revision changes. A previously accepted command can only replay its original receipt.

Acknowledgment checks the save's local generation and current head. A recovered old receipt cannot roll local state back after a newer save. If clean, load the latest saved generation; if dirty, retain work for explicit conflict handling. No unload mutation or automatic background teacher save.

If receipt lookup succeeds but the latest-head read fails, keep the saved receipt and an acknowledgment-pending state. Retry the lightweight head check. Never mount the historical receipt root as if it were current. This is receipt recovery, not another mutation.

## One editable tab and manual comparison

Reuse the Web Locks behavior of web/active-app-session.js through an injected gate. Acquire the experiment/account workspace lock before editing or outbox recovery. Other tabs are read-only. A comparison tab is capability-limited to reading even if it gains focus. Use existing unsupported-state handling if Web Locks is unavailable; avoid an additional lease protocol.

The comparison URL selects an immutable observed generation, with authorization performed normally. It reuses the Classes read-only rendering. Never silently switch the comparison to another generation while the teacher is reviewing it.

On mismatch, preserve the local draft and offer the newer saved workspace in a read-only tab. The teacher manually copies desired changes into the draft and explicitly saves anyway against the reviewed revision. A newer server revision requires renewed confirmation. Document saving before switching devices and manual recovery expectations.

Sign-out/account switch invalidate in-flight responses and release ownership. A response for the previous account cannot repaint or acknowledge the new account's workspace. An abandoned tab's late lock callback must release immediately.

## Freshness

On authenticated initial load, hydrate cached state then check the lightweight head. Update a clean copy when newer. Keep a dirty copy intact. Reuse current offline identity behavior without inventing offline authentication.

After confirmed Save, set needs_freshness_check. Before the next edit while clean, request the manifest once, update if necessary and re-resolve the clicked entity. Clear the flag only on successful verification. If unreachable, allow local drafting and retain the pending flag; the eventual explicit save checks its base revision. This is the prototype's reversible technical choice for failed checks. The authoritative save-conflict rule still applies.

Manual refresh and reconnect verify current access. Automatic teacher polling is unnecessary for this prototype. Known student participation boundaries can update local status, with server validation on writes.

## Render compatibility

Return the same current Classes render model, including name/title aliases, dates, units, lessons, assignments, mixed order, periods, labels/favorites, revisions and links. Reuse searchTeachingClasses and organizer preferences. Archive catalogs include compact class/unit/item title records and order so hierarchical search and full class rows behave as today before full content is fetched.

The adapter owns experimental transport for organizer labels, favorites, memberships, copy, lifecycle, title and roster commands as well as dashboard load. Teacher changes update local generation data and flush through the same explicit-save mapping. Student personal preferences use their scoped revisioned endpoint. Include tag names and replacement children in catalog search records. Never let an experimental control silently fall through to a legacy class write.

## Completion evidence

Test local crash recovery, quota failure, reload, offline drafting, account switching during requests, competing tabs, read-only comparison, frozen retries, late receipts, freshness-check failure and a deleted click target. Verify zero data calls for cached expand/filter/reorder. PR 7 exercises these ports through the actual Classes entry and compares the existing layout and workflow.
