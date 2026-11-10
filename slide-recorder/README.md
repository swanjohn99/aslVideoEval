# Local Slide Recorder in ClipResponse

This app is served by the main ClipResponse Worker at `/slide-recorder/` and linked from the classes page.

- All HTML and static assets require the existing Google session.
- Videos are encoded in the browser as silent H.264 MP4s with Mediabunny, staged in the Origin Private File System, and downloaded locally when recording stops.
- **No recording is uploaded to R2 or persisted as LMS data.**
- The repo-level Chrome Manifest V3 extension in [`../extension/`](../extension/) arranges the presentation tab and handles shortcuts. Load the root `extension/` folder unpacked in Chrome for the complete workflow.
- The extension also recognizes the old Hudson Getaways page during migration.

The root `npm run build:cloudflare` builds this nested Vite application and copies it to `dist/slide-recorder/`.

For local development, run `npm ci --prefix slide-recorder` and `npm run dev --prefix slide-recorder`. To test, run `npm run test --prefix slide-recorder` and `npm run test:extension --prefix slide-recorder`.
