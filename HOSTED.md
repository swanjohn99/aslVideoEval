# Still on GitHub Pages

Still is published as a static site at [https://www.hudsongetaways.com/aslvideoeval/](https://www.hudsongetaways.com/aslvideoeval/). The public repository is `swanjohn99/swanjohn99.github.io`; the deploy action copies only this repository's `web/` files into its `aslvideoeval/` directory and serves `hosted.html` as `aslvideoeval/index.html`. The existing root site, CNAME, and other project folders stay in place. The Pages site does not call the Python hosted API.

## Teacher laptop folders

Open the Pages URL in desktop Chrome or Edge and choose **Browse for video**. The selected folder holds student videos and review data. A typical layout is:

```text
Classes/
  Week 1/
    Student.mp4
    data/
      still-reviews.json
      media/                 # private teacher recordings
      library/               # reusable shelf, when catalog.json already exists
        catalog.json
        media/               # reusable clips
    evaluated/               # exported MP4s
```

The app looks for a reusable shelf at `<selected video folder>/data/library/` when it contains `catalog.json`. Use **Set up library folder** to choose or change the shelf folder at any time. If no shelf is set up yet, **Reusable recordings** also asks you to choose one. The chosen folder should be kept on the teacher's laptop and contain `catalog.json` plus `media/`; its handle is remembered by the browser, and an explicitly chosen folder remains selected. A new chosen folder is initialized with an empty catalog and media folder. Copying a recording to the reusable shelf writes an immutable media file first, then updates `catalog.json`. A catalog without a `revision` is treated as revision 0. Revision checks prevent one browser window from silently overwriting another window's shelf edits.

Review notes, private recordings, reusable clips, and exported MP4s stay on the laptop. The app never uploads them. Keep `data/` and `evaluated/` with the video folders in the ordinary local backup. The folder picker requires current desktop Chrome or Edge over HTTPS; stored folder permission may expire, in which case choose the folder again.

Student preview reads local files. **Export final MP4** passes local `File` objects to the WebCodecs renderer and writes the result to `evaluated/`. The app does not alter source videos or automatically convert them.

## Publish setup

The workflow at `.github/workflows/deploy-pages.yml` runs on pushes to `main` and can also be started with **Actions → Publish Still to GitHub Pages → Run workflow**. It checks out this repository, clones `swanjohn99/swanjohn99.github.io` over HTTPS using a fine-grained token, replaces only `aslvideoeval/` with the contents of `web/`, copies `hosted.html` to `aslvideoeval/index.html`, and pushes a commit only if those files changed. No `data/`, library, or video files are published. The public repository root and other folders are untouched.

For the one-time setup, create a fine-grained personal access token for only `swanjohn99/swanjohn99.github.io`, with **Contents: Read and write**. Add the token in this repository under **Settings → Secrets and variables → Actions** as `PAGES_DEPLOY_TOKEN`. Keep the token in the Actions secret; do not commit it or paste it into chat. GitHub Pages must already serve `swanjohn99.github.io` with its existing `www.hudsongetaways.com` CNAME.

## Checks

Run `npm run test:hosted` for the hosted browser workflow. It verifies local review writes, private recordings, reusable shelf media and catalog writes, local playback/rendering, exports, and that no library API calls are made. The FFmpeg dependency is used only by the test to generate a browser fixture.

The Python hosted API and its unit tests remain in the repository for their existing use; the Pages app does not call them.
