import {cp, mkdir, readFile, writeFile, access, rm} from 'node:fs/promises';
import {writeReleaseManifest} from './lifecycle-release.mjs';
import {buildClassesOffline} from './classes-offline-build.mjs';
import {assembleHtmlPages} from './html-partials.mjs';
import {buildHelpContent} from './build-help.mjs';
if (await access('help-articles').then(() => true, () => false)) {
  await buildHelpContent();
}
await mkdir('dist', {recursive: true});
await cp('web', 'dist', {recursive: true});
await assembleHtmlPages({outputRoot:'dist'});
// The Worker returns 404 for this page outside prototype. Keep it out of
// the ordinary release asset list, including when reusing a prototype dist.
if (process.env.PROTOTYPE_BUILD !== '1') {
  await rm('dist/prototype-login.html', {force: true});
}
await rm('dist/templates', {recursive:true, force:true});
// The cloud entry starts with the current layout; standalone review is unchanged.
const studioHtmlPath = 'dist/index.html';
const studioHtml = await readFile(studioHtmlPath, 'utf8');
await writeFile(studioHtmlPath, studioHtml
  .replace('<html lang="en">', '<html lang="en" data-studio-startup>')
  .replace('<main class="workspace">', '<main class="workspace teacher-right-navigation teacher-content-compact" data-studio-panel-side="right">')
  .replace('id="studio-startup" aria-label="Opening Studio" hidden', 'id="studio-startup" aria-label="Opening Studio"'));
await cp('shared/classes-data', 'dist/shared/classes-data', {recursive: true});
await cp('shared/media-fingerprint.js', 'dist/shared/media-fingerprint.js');
await cp('shared/lifecycle-contracts.js', 'dist/shared/lifecycle-contracts.js');
if (await access('shared/help-center.js').then(() => true, () => false)) {
  await cp('shared/help-center.js', 'dist/shared/help-center.js');
}
// Bundle local-only Slide Recorder in the same Worker assets.
await cp('slide-recorder/dist', 'dist/slide-recorder', {recursive: true});
const recorderHtmlPath = 'dist/slide-recorder/index.html';
const recorderHtml = await readFile(recorderHtmlPath, 'utf8');
if (!recorderHtml.includes('/release-guard.js')) {
  await writeFile(recorderHtmlPath, recorderHtml.replace('</head>', '    <script type="module" src="/release-guard.js"></script>\n  </head>'));
}
const modules = ['browser-media-store.js','upload-manager.js','cloudflare-media-transport.js','playback-manager.js','cached-player.js'];
const modulesPresent = (await Promise.all(modules.map(file => access('web/' + file).then(() => true, () => false)))).every(Boolean);
// Enable the new protocol only after PR1↔PR2 routing and PR3 grants pass E2E checks.
const mediaModulesReady = modulesPresent && process.env.CLIPRESPONSE_MEDIA_V2_ENABLED === '1';
await writeFile('dist/runtime-config.js', "export const mode = 'cloudflare';\nexport const mediaModulesReady = " + mediaModulesReady + ";\n");
await writeReleaseManifest();
await buildClassesOffline();
