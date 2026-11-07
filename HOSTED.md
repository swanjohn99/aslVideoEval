# Browser-folder studio

The browser-folder edition is a static version of Still for a teacher who wants reviews, recordings, and exports to remain on their computer. It uses the same review interface and browser video renderer as the Cloudflare application, without accounts or remote video storage.

## Requirements

Use current desktop Chrome or Edge from HTTPS or localhost. The File System Access API is required to select folders. Browser permission can expire, in which case choose **Reconnect folder** and grant access again.

## Folder layout

After choosing a folder containing student videos, Still stores review metadata and exports alongside those videos:

```text
Chosen folder/
  Student A.mp4
  Student B.mov
  data/
    still-reviews.json
  evaluated/
    Student A.mp4
```

Student videos are not uploaded. Review notes, recordings, reusable clips, and evaluated MP4s remain on the computer.

## Reusable response library

Choose **Library folder** to create or connect a reusable response library. The folder contains `catalog.json` plus a `media/` directory. Media is written before the catalog is updated, and catalog revisions prevent one browser window from silently overwriting another.

Archive hides a response while preserving earlier reviews that use it. Physical deletion and automatic cleanup are not available in this edition.

## Limitations

The browser-folder studio does not include:

- user accounts, classes, or student publishing
- motion tracking
- native filesystem utilities outside browser-granted folders
- automatic source-video conversion
- automatic cleanup or physical reusable-clip deletion

MP4 export uses the browser's WebCodecs implementation. Large reviews can exceed browser memory or encoder limits.

## Development

The checked-in `web/runtime-config.js` selects `browser` mode. The production build writes a separate `dist/runtime-config.js` that selects `cloudflare` mode.

The static integration command is:

```sh
npm run test:hosted
```
