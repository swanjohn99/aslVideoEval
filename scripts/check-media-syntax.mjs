import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const REQUIRED_MEDIA_FILES = Object.freeze([
  'web/media-sync-worker.js',
  'web/media-sync-worker-client.js',
  'web/classes-data/comment-controller.js',
  'web/app.js',
  'web/studio-live-sync.js',
  'web/written-response.js',
  'web/student-assignment-review.js',
  'web/local-video-retention.js',
  'web/cloudflare-storage.js',
  'web/browser-media-store.js',
  'web/media-session.js',
  'web/workspace-media-rebase.js',
  'web/unit-discussion.js',
  'web/assignment-lesson.js',
  'web/cloud-portal.js'
]);

export const OPTIONAL_RETIRED_MEDIA_FILES = Object.freeze([
  'web/comment-sync.js',
  'web/media-sync-ui.js',
  'web/quiz-student.js',
  'web/lesson-content-editor.js'
]);

export function checkMediaSyntax(cwd = process.cwd()) {
  const checked = [];
  for (const file of REQUIRED_MEDIA_FILES) {
    const abs = resolve(cwd, file);
    if (!existsSync(abs)) throw Error('Missing required media file: ' + file);
    execFileSync(process.execPath, ['--check', abs], {stdio: 'pipe'});
    checked.push(file);
  }
  for (const file of OPTIONAL_RETIRED_MEDIA_FILES) {
    const abs = resolve(cwd, file);
    if (!existsSync(abs)) continue;
    execFileSync(process.execPath, ['--check', abs], {stdio: 'pipe'});
    checked.push(file);
  }
  return checked;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  checkMediaSyntax(process.cwd());
}
