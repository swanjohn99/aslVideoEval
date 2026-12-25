---
id: local-storage-and-sync
title: Local storage and synchronization
roles: teacher, student
order: 2
summary: How ClipResponse stores local data in your browser and synchronizes updates automatically when you are online.
---

## How local storage works {#how-local-storage-works}

ClipResponse stores cached class data, unsaved drafts, and queued media inside your browser's local storage (IndexedDB). Data is isolated by signed-in account, so signing out or clearing one account never exposes another account's work.

## Automatic synchronization in Studio and Classes {#automatic-sync}

- While you are online and actively viewing an open published item in Studio, ClipResponse checks automatically for new comments, teacher replies, instruction updates, quiz progress, and published feedback.
- Automatic updates apply in place without interrupting video playback, stopping a recording, or discarding unsaved text drafts.
- Closed items, inactive classes, and collapsed panels do not poll continuously; they check for updates when you return to the tab, reconnect, or reopen them.
- Returning to Student Classes silently refreshes enrolled classes and personal tags.

## Manual refresh and release updates {#manual-refresh}

If you want to check immediately, use the **Refresh** control in Studio or Classes. When a new version of ClipResponse is deployed, open tabs reload automatically so your browser does not send stale data, while preserving your local work.
