# Slides and Camera Window Arranger

Use this Manifest V3 extension with the ClipResponse Slide Recorder or the local development recorder. It moves one explicitly selected HTTP(S) tab into a Chrome popup beside the camera and relays layout and recording shortcuts from that page to the recorder without activating the recorder tab.

## Install and use

1. Open the recorder, then use **Load unpacked** at `chrome://extensions` and select the repository's root `extension/` folder.
2. Refresh the recorder so its content script can register a unique recorder session.
3. Enable the camera, activate the page you want to record, and open the extension popup.
4. Select the recorder and page, then choose **Start**. This arranges the page, opens camera view, and reveals the recorder's persistent control dock.
5. Select **Record** in the dock, choose the arranged presentation tab in Chrome's picker, and recording begins immediately. Use **Stop**, **Pause/Resume**, the layout buttons, or **Exit** from the same dock.

The keyboard controls below remain optional. Opening the extension while the selected page is active grants Chrome's shortcut-based page-capture access; a registered recording shortcut can also grant access when needed. If the dock already prepared a picker-selected stream, shortcuts reuse it rather than creating a second capture.

| Windows/Linux | macOS | Action |
| --- | --- | --- |
| `Ctrl+Shift+1` | `Control+Shift+A` | Page 50%, camera 50%, then focus the presentation window |
| `Ctrl+Shift+2` | `Control+Shift+S` | Page 65%, camera 35%, then focus the presentation window |
| `Ctrl+Shift+3` | `Control+Shift+D` | Page 75%, camera 25%, then focus the presentation window |
| `Ctrl+Shift+4` | `Control+Shift+F` | Page only, then focus the presentation window |
| `Ctrl+Shift+Space` | `Control+Shift+Space` | Authorize, start, or stop recording |
| `Ctrl+Shift+X` | `Control+Shift+X` | Pause or resume an active recording |

There is no manual shortcut assignment. The optional shortcuts work on Windows and macOS while the arranged Chrome page or recorder page has focus. They do not work while another application has focus.

## Behavior and reliability

The content scripts install capturing-phase `keydown` listeners at `document_start`. A shortcut is ignored for repeats, modifier combinations, IME composition, editable controls, and media elements. Space, arrow keys, mouse navigation, and embedded video controls are not intercepted. Permitted iframes receive their own listener, so a frame with keyboard focus can relay one command without a duplicate top-frame event.

Every handled key follows this path:

`focused content script → background service worker → recorder content script → recorder command handler`

Each command has a unique ID and an explicit succeeded, failed, or rejected acknowledgment. The recorder bridge caches command results to prevent duplicate execution. Recorder operations are serialized and use explicit `START`, `STOP`, `PAUSE`, and `RESUME` actions after querying actual state. A lost acknowledgment is reported; the extension does not blindly retry a state-changing command. The next keypress reconciles state again.

The extension service worker logs every shortcut it receives and the final command outcome. Open the service worker console from `chrome://extensions` and filter for `Slide Camera Recorder shortcut`. A received shortcut includes its source, key, command ID, tab ID, and frame ID; the completion log adds operation, recorder state, status, and message. If no received log appears, the browser or page filtered the key before it reached the service worker.

The recorder registers its tab ID and unique page-session ID in `chrome.storage.session`. A service-worker restart reads and validates that registration before sending anything. Reloading the recorder replaces the old session. Closing or navigating the recorder clears stale registration. Choosing/arranging a recorder is the explicit session selection, so multiple open recorder tabs are never guessed between.

If a recorder is unavailable, a small nonintrusive notice appears in the focused page. Stopping still uses the recorder's existing MP4 finalization and automatic download flow.

## Permissions and scope

The extension uses `tabs` for the explicit page/recorder selection, `activeTab` for Chrome's per-tab command invocation grant, `tabCapture` for recording the arranged page, and `storage` for arrangement and session state. Static content scripts are present on HTTP(S) pages, but keyboard capture is enabled only for the selected arranged tab. The recorder bridge accepts only loopback HTTP development pages, the legacy Hudson Getaways `/sliderecorder` path, and ClipResponse's `/slide-recorder` on staging and production.

After updating the unpacked extension, reload it and refresh both the recorder and arranged page so their content-script contexts match.

## ClipResponse deployment

Open the recorder from the ClipResponse Classes page, or visit `https://clipresponse-staging.michelle-boruah.workers.dev/slide-recorder/` (staging) and `https://lms.visiblyed.com/slide-recorder/` (production). The same Google sign-in protects the recorder page. Recorded videos are downloaded to your computer; the recording code makes no Cloudflare R2 or D1 uploads. The old Hudson Getaways controller remains temporarily supported.
