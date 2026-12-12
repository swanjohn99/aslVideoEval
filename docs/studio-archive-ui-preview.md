# Student Studio archive mode — UI preview

Status: visual prototype only; not an implemented archive feature. See [legal matters](legal-matters.md) for the pending policy review.

- Place a labeled **Archived classes** button immediately after the existing breadcrumb, visible only in the signed-in cloud Student Studio (including the empty-class state).
- Open a compact class picker with illustrative archived classes, snapshot dates, and an import control. Selecting a sample opens a visual preview of the amber archive header with Class / Unit / Lesson or Assignment hierarchy and **Back to online mode**. Use the existing shared warning palette and familiar Studio controls; distinguish archive mode with text as well as color.
- No separate archive-management page is proposed. The eventual implementation should reuse the Student Studio and breadcrumb against a local read-only data source, preserving the live selection when returning. Actual class authorization is checked when acquiring an export, not on viewing a valid archive, subject to legal review.
- This preview uses an isolated native modal: the real Studio stays unchanged and inert behind the mock header. Example records are static, import is disabled, and no archive data, authentication, permission, persistence, synchronization or media behavior is connected. The live application is not actually switched offline and existing background work is not stopped. The preview has explicit labels to prevent confusion.
- Teacher permission and student export controls, actual import/export, and archive-mode wiring are deferred until the design and legal policy are approved.

## Visual acceptance

In Student Studio, click Archived classes, choose either sample class, review the amber breadcrumb header and return using Back to online mode. Escape/Close should also return. Check narrow screens and keyboard focus. Teacher Studio and standalone review must not display the new control. No real class selection or data changes should result.
