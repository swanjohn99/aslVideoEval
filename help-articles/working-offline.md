---
id: working-offline
title: Working offline
roles: teacher, student
order: 1
summary: How to tell when you are offline, what works without internet, how videos and drafts stay on your device, and how changes sync when you reconnect.
---

## How you know you are offline {#detecting-offline}

ClipResponse watches your browser connection and updates status indicators automatically:

- **Studio header**: The connection indicator switches from **Online** to **Offline**, and the save state shows **Cloud Save queued · local copy retained** or **Publish queued · local copy retained** when a save is waiting to sync.
- **Student Studio offline badge**: When videos for your current view are already saved locally with valid offline permissions, Studio displays **Ready for offline use**.
- **Classes workspace**: The workspace status area shows **Ready for offline workspace editing (page and assets cached)** once the Classes shell is cached, or **Offline workspace not ready yet** if you have not opened Classes online first. Unsynced edits show **Saved locally · Not synced**.
- **Class, Unit, Lesson, and Assignment Libraries** show cached entries while checking for updates. You can search and expand them while saves are pending. If updates fail or no entries are cached, reconnect and select **Refresh workspace**. Read-only tabs show only saved versions.
- **Activity popup**: Open **Activity** next to your account initials to see tasks that are waiting for a connection, uploading, or need attention. Offline waiting is shown as waiting, not as an error.

If you share a browser or switch accounts, Classes may ask you to reconnect before showing saved work. Open Classes online with your own account. Wait for **Ready for offline workspace editing** before going offline. Your local drafts stay on the device.

## What teachers and students can and cannot do offline {#teacher-student-capabilities}

### Teachers

- **Can do offline (after opening online first)**: Edit cached Classes and Library items, organize tags and favorites, author text and video instructions in the workspace editor, and queue saves locally.
- **Cannot do offline**: Open Studio for the first time without an active tab (Studio is network-only for initial page load), copy class invitation links for unpublished or unconfirmed classes, check for new student submissions, or confirm server-side publication.

### Students

- **Can do offline (after opening online first)**: Watch videos already cached on the device, work on untimed ordinary assignments, answer untimed video quiz checkpoints, draft written responses, and record video responses that queue locally.
- **Cannot do offline**: Start a **timed evaluation** or **timed quiz** (the server must verify the timer and attempt limit online), open videos or assignments that were never cached on this device, or load Studio from scratch while offline.

## Work on your device versus work accepted by the server {#device-vs-server}

ClipResponse separates local saves from server-confirmed saves so you always know what is final:

- **Saved locally on this device**: Your browser stores drafts, queued class edits, and recorded videos in local storage (IndexedDB) for your signed-in account. Local work is not visible to other users or on your other devices yet.
- **Accepted by the server**: Once you reconnect and synchronization succeeds, the server records the new revision. In Classes, the status changes to **All changes saved** with the confirmed timestamp and revision number.

## Pending uploads and video retained on this device {#pending-uploads}

When you record or upload a video while offline, or when an upload is interrupted:

- ClipResponse keeps the video bytes on your device and queues the upload automatically.
- You may see a notice such as **Video retained on this device. Retry synchronization from Activity, then reopen this item.**
- When your connection returns, ClipResponse retries eligible uploads automatically in the background.
- Dismissing an Activity notice never deletes your saved local video or draft.

## Checking synchronization status and recovering from failures {#sync-recovery}

1. Select **Activity** next to your account initials in Studio, Classes, or Library.
2. Review unresolved errors at the top, followed by warnings and waiting tasks. Each entry shows when its latest status was reported, in your device's timezone. For old instruction or preserved-work notices, **Dismiss notice** hides only the report; it does not cancel synchronization or discard work. Open Saved Work to review preserved items before deciding what to do with them.
3. After reconnecting to the internet, select **Retry** on any paused or failed item.
4. In Classes, if a save was blocked by a conflict with newer work on another device, compare your local draft and use **Discard local changes and load latest** once you have copied anything you want to keep.
5. If an assignment changed or split while you were offline, ClipResponse pauses submission and keeps your local work. Review the updated instructions or contact your teacher before submitting.

## Risks of clearing browser data or switching devices {#local-storage-risks}

- **Do not clear browser site data** while you have unsaved edits or pending uploads. Clearing browser storage permanently removes local drafts and queued videos that have not reached the server.
- **Finish syncing before switching devices.** Local drafts and queued videos stay only on the device where you created them.
- **Use one account per browser session.** Local cached videos and Activity records are isolated by signed-in account and are never shared across accounts.

## Deadlines, sign-in, and uncached content {#offline-limitations}

- **Deadlines still apply**: A device clock cannot override an assignment due date, grace period, or manual closure. When you reconnect, the server checks the real deadline and current access rules.
- **Access changes sync on reconnect**: If a teacher hides a class, removes enrollment, or revokes assignment access while you are offline, those changes take effect on reconnect. Cached items are removed and queued writes pause while preserving unsent drafts for manual recovery.
- **Sign-in expiration**: If your session expires, queued uploads pause until you sign in again.
- **Uncached media**: If a video was never downloaded to your device, playing it offline shows **This video is not saved on this device.** Connect to the internet to load it.
