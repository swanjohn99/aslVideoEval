import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeCommentRichText} from '../../shared/classes-data/comment-rich-text.js';

const MSG = 'RED-GREEN: comment rich-text normalization must preserve trimmed image alt text';

test('Accessibility contracts preserve attachment alt text, video-only evaluation fallback, and accessible dialog naming', () => {
  const normalized = normalizeCommentRichText([
    {
      type: 'attachment',
      id: 'attachment:11111111-1111-4111-8111-111111111111',
      name: 'handshape.png',
      size: 2048,
      created_at: 1700000000000,
      alt: '  Open-5 handshape illustration  ',
    },
    {
      type: 'attachment',
      id: 'attachment:22222222-2222-4222-8222-222222222222',
      name: 'divider.png',
      size: 512,
      created_at: 1700000000001,
      alt: '',
    },
  ]);

  assert.equal(normalized[0].alt, 'Open-5 handshape illustration', MSG);
  assert.equal(normalized[1].alt, '', MSG);

  const longAlt = normalizeCommentRichText([
    {
      type: 'attachment',
      id: 'attachment:33333333-3333-4333-8333-333333333333',
      name: 'chart.png',
      size: 1024,
      created_at: 1700000000002,
      alt: 'x'.repeat(400),
    },
  ]);
  assert.equal(longAlt[0].alt.length, 300);

  const timedEval = readFileSync('web/timed-evaluation.js', 'utf8');
  assert.match(timedEval, /audio:false/);
  assert.match(timedEval, /aria-labelledby/);

  const appSource = readFileSync('web/app.js', 'utf8');
  assert.match(appSource, /shortcuts_disabled/);
  assert.match(appSource, /dialogReturnFocus/);

  const dialogsHtml = readFileSync('web/templates/library-confirmation-dialogs.html', 'utf8');
  assert.match(dialogsHtml, /aria-labelledby="library-impact-heading"/);
  assert.match(dialogsHtml, /aria-labelledby="library-choice-heading"/);

  const welcomeHtml = readFileSync('web/welcome.html', 'utf8');
  assert.match(welcomeHtml, /Select a role to continue/);
});
