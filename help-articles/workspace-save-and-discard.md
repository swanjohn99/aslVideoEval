---
id: workspace-save-and-discard
title: Workspace save and discard
roles: teacher
order: 4
summary: How automatic saving, manual Save changes, conflict warnings, and Discard changes work in Classes and Libraries.
---

## Automatic saving per class or Library entry {#automatic-saving}

In Classes and instructional Libraries, ClipResponse saves automatically when you finish an action—such as applying an editor change, toggling a favorite, publishing or unpublishing, reordering, copying, or confirming a deletion. Typing inside a field does not trigger partial server saves mid-edit.

## Adding a copy to a Library {#independent-library-copies}

Use **Save to Class Library** or **Add to Library** in Classes or an eligible Studio editor. You can keep working in the same tab, even if another tab is editing the destination Library. Finish any open instruction edit or pending video replacement first. Copying leaves other drafts alone.

- **Sync pending** means the copy is on this device. The editable Library shows it immediately. Read-only tabs show it after the server confirms the save.
- Open **Activity** to check progress. Each copy has a short identifier so you can tell matching titles apart. If synchronization stalls, reconnect and select **Retry** for that copy. Selecting **Add to Library** again creates another copy.
- If the server rejects the copy, review it in the editable Library. **Discard local copy** removes that failed local change and reloads any saved version. It does not discard other edits.

## Saving while offline or after an error {#offline-or-failed-saves}

- If you are offline or a save fails, your changes stay saved locally for that class or Library entry.
- The status bar displays **Saved locally · Not synced** or **Save not confirmed · Retry to verify**.
- When you reconnect, ClipResponse retries automatically, or you can select **Save changes** manually.

## Resolving save conflicts and discarding local changes {#conflicts-and-discard}

If another browser or device saved a newer version of the same class, ClipResponse blocks overwriting it and displays **Conflict · Local changes retained**.

1. Copy any local text or settings you want to keep.
2. Select **Discard local changes and load latest** (or **Discard changes and reload** in the toolbar).
3. Wait for the latest server version to load, then reapply any needed edits and save.
