# GitHub Pages, library on the laptop

Serve the Still website from the existing public GitHub Pages repo. The reusable library stays in a folder on the teacher laptop, same as the student videos. No Coolify app, no new server, and no library files in the publish step.

## Work

- Read and write the reusable shelf in the laptop folder (`catalog.json` plus media) and stop `web/hosted.js` from calling `/api/hosted`.
- Replace the VPS deploy workflow with an action that copies only `web/` into `still/` on `swanjohn99/swanjohn99.github.io`.
- Point the hosted browser test at the local library files, and document the Pages URL and the laptop folder layout.

## Why this shape

The teacher site can be static. [web/hosted.js](web/hosted.js) already keeps reviews, private recordings, and MP4 exports in the folder chosen in Chrome or Edge. The only remote calls are `/api/hosted/library` and `/api/hosted/media`. Those move onto the laptop. GitHub Pages then only has to serve the HTML and JavaScript.

Coolify, the VPS container, and Google Drive are out of this work. [.github/workflows/deploy-vps.yml](.github/workflows/deploy-vps.yml) is replaced so a push to `main` does not SSH to the VPS.

```mermaid
flowchart LR
  laptop[Teacher laptop]
  pages[www.hudsongetaways.com/still]
  privateRepo[private aslVideoEval]
  publicRepo[swanjohn99.github.io]
  privateRepo -->|web files only| publicRepo
  publicRepo --> pages
  laptop -->|folder picker| pages
```

## Local library

The shelf uses the catalog shape already in [data/library/catalog.json](data/library/catalog.json): `schema_version`, `library`, and `assets`, with clips in a sibling `media/` directory. [web/hosted.js](web/hosted.js) currently expects `entries` and loads them from the server. Change it to use `library`.

- Store the shelf at `<video folder>/data/library/` when that catalog exists. `data` is already hidden from the folder browser in [web/hosted-files.js](web/hosted-files.js).
- Otherwise remember a second folder handle, the directory that contains `catalog.json` and `media/`. The reusable-recordings button asks for it once.
- Writes stay on disk: immutable `media/<asset-id>.<ext>` files, then an updated `catalog.json`. Keep the revision check used for `still-reviews.json`. A catalog with no `revision` starts at 0.
- Playback and export pass a `File` into the renderer. [web/video-render-worker.js](web/video-render-worker.js) already accepts `media.file`. Remove the `/api/hosted/media/...` URLs, including preview.
- Load the catalog after the video folder is restored. An empty shelf is fine before a folder is chosen.
- Update the help line in [web/hosted.html](web/hosted.html): a library save copies the recording into the local shelf. It does not upload.

The Python hosted API can stay for its unit tests. The Pages site does not call it.

## Publish

The public site repo is [swanjohn99/swanjohn99.github.io](https://github.com/swanjohn99/swanjohn99.github.io). Its CNAME is `www.hudsongetaways.com`, and the root `index.html` plus the other project folders stay as they are. This app is added as `still/`, so the teacher opens `https://www.hudsongetaways.com/still/`.

The new workflow in this private repo:

- Runs on push to `main` and `workflow_dispatch`.
- Checks out this repo, copies `web/` into `still/` on the public repo, then copies `hosted.html` over `still/index.html` so the local-mode `index.html` is not what Pages serves.
- Does not copy `data/`, `data/library/`, or any video. `web/` has no media files.
- Commits only when `still/` changed, with `git -c user.name=swanjohn99 -c user.email=bora.india@gmail.com`. No `git config`.
- Pushes with a write deploy key for `swanjohn99.github.io`, stored in this repo as secret `PAGES_DEPLOY_KEY`. The workflow's `GITHUB_TOKEN` cannot push to the other repository.

One-time setup: create that deploy key, add the public half to the Pages repo with write access, and save the private half as the secret. Verify the GitHub host key before trusting it.

Relative script and worker URLs in `web/` already work from `/still/`. Do not add a root `.nojekyll`; that would change how the rest of the Hudson site is published.

## Checks

Update [scripts/test-hosted.cjs](scripts/test-hosted.cjs) so a library save creates `catalog.json` and a media file on the fake folder, and the mock server receives no library upload. Run `npm run test:hosted` before relying on the publish. Rewrite the deployment part of [HOSTED.md](HOSTED.md) to this Pages URL and the laptop shelf. Leave the committed private-repo clips where they are; this action does not publish them, and removing them from private git history is separate work.
