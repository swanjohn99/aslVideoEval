# Shared Still studio on GitHub Pages

Both localhost and `https://www.hudsongetaways.com/aslvideoeval/` load `web/index.html`, `web/style.css`, and `web/app.js`. The checked-in `web/runtime-config.js` selects server storage. The Pages workflow copies `web/` to the public `aslvideoeval/` folder and changes only the copied runtime configuration to browser storage.

The browser adapter reuses `LocalFolders`, the existing `data/still-reviews.json` files, the reusable `catalog.json` and media directory, and each source folder's `evaluated/` exports. It presents the same workspace shape to the shared studio. The server adapter retains the Python API for local use. The older `hosted.html` and Python hosted routes are retained for compatibility.

Browser storage runs recording, library editing, preview, and WebCodecs MP4 export on the teacher laptop. Tracking, automatic conversion, native folder opening, cleanup, and physical library deletion require Python and are disabled on Pages. The static integration test serves the shared page under `/aslvideoeval/` and rejects API or missing-asset requests.

See `HOSTED.md` for the current publishing setup and user-facing storage behavior.
