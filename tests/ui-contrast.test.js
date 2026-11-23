import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {videoDialogStyle} from '../web/video-dialog-theme.js';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

function contrastRatio(foreground, background) {
  function luminance(hex) {
    let rgb = hex.replace('#', '');
    if (rgb.length === 3) rgb = [...rgb].map(digit => digit + digit).join('');
    assert.match(rgb, /^[0-9a-f]{6}$/i);
    const linear = [0, 2, 4].map(i => {
      const channel = Number.parseInt(rgb.slice(i, i + 2), 16) / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    return linear[0] * .2126 + linear[1] * .7152 + linear[2] * .0722;
  }
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

function rule(styles, selector) {
  const quoted = selector.replace(/[^A-Za-z0-9_-]/g, char => '\\' + char);
  const match = styles.match(new RegExp('(?:^|[}\\n])\\s*' + quoted + '\\s*\\{([^}]*)\\}', 'm'));
  assert.ok(match, 'Missing CSS selector ' + selector);
  return match[1];
}

function declaration(styles, selector, property) {
  const text = rule(styles, selector);
  const match = text.match(new RegExp('(?:^|;)\\s*' + property + '\\s*:\\s*(#[0-9a-f]{3}(?:[0-9a-f]{3})?)(?=\\s*(?:;|$))', 'i'));
  assert.ok(match, 'Missing hex ' + property + ' on ' + selector);
  return match[1];
}

test('video recorder and popup share a readable independent light palette', () => {
  const tokens = Object.fromEntries(videoDialogStyle.split(';').map(pair => {
    const colon = pair.indexOf(':');
    return [pair.slice(0, colon), pair.slice(colon + 1)];
  }));
  assert.equal(tokens.background, '#fff');
  assert.equal(tokens.color, '#000');
  assert.equal(tokens['color-scheme'], 'light');
  for (const [fg, bg] of [
    ['--text', 'background'],
    ['--muted', 'background'],
    ['--text', '--soft'],
    ['--mint-ink', '--mint'],
  ]) {
    assert.ok(contrastRatio(tokens[fg], tokens[bg]) >= 4.5, 'Low-contrast dialog colors: ' + fg + ' / ' + bg);
  }
  for (const path of ['web/unified-recorder.js', 'web/student-recorder.js']) {
    const js = source(path);
    assert.match(js, /from '.\/video-dialog-theme\.js'/);
    assert.match(js, /dialog\.style\.cssText = videoDialogStyle;/);
  }
  for (const path of ['web/style.css', 'web/lms.css']) {
    const styles = source(path);
    assert.ok(styles.includes('.student-record-dialog button:hover:not(:disabled)'));
    assert.ok(styles.includes('.student-record-dialog button.primary:hover:not(:disabled)'));
    assert.ok(styles.includes('.student-record-dialog button:disabled'));
  }
});

test('slide-recorder interactive text and help labels meet 4.5:1 contrast', () => {
  const styles = source('slide-recorder/src/ui/styles.css');
  for (const selector of [
    '.shortcut-item summary:hover', '.source-icon', '.camera-icon',
    '.badge', '.secondary', '.status-icon', '.record-button',
  ]) {
    const fg = declaration(styles, selector, 'color');
    const bg = declaration(styles, selector, 'background');
    assert.ok(contrastRatio(fg, bg) >= 4.5, selector + ': insufficient foreground/background contrast');
  }
  for (const [selector, background] of [
    ['input::placeholder', '#fff'],
    ['.help-text', '#fff'],
    ['.card-heading p', '#fff'],
    ['.composition-card p', '#fff'],
    ['.shortcut-more', '#fafbfc'],
    ['.recording-status span:not(.status-icon)', '#fff'],
    ['.capability-heading p, .capability-footnote', '#fff'],
    ['.intro-copy', '#f5f7fa'],
    ['footer', '#f5f7fa'],
  ]) {
    const fg = declaration(styles, selector, 'color');
    assert.ok(contrastRatio(fg, background) >= 4.5, selector + ': insufficient label contrast');
  }
  assert.match(rule(styles, '.record-button:disabled'), /opacity:\s*1/);
});

test('light homepage icons and sign-in glyph have readable colors', () => {
  const landing = source('web/lms.css');
  for (const selector of ['.login-icon', '.preview-app-icon']) {
    const style = rule(landing, selector);
    const gradient = style.match(/linear-gradient\(135deg,\s*(#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/i);
    assert.ok(gradient, 'Expected gradient for ' + selector);
    for (const shade of gradient.slice(1)) {
      assert.ok(contrastRatio('#fff', shade) >= 4.5, selector + ': white icon blends into the gradient');
    }
  }
  const portal = source('web/cloud-portal.css');
  assert.ok(contrastRatio(
    declaration(portal, '.google-mark', 'color'),
    declaration(portal, '.google-mark', 'background'),
  ) >= 4.5);
});
