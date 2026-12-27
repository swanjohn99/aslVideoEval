import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export const DESKTOP_VIEWPORTS = Object.freeze([
  Object.freeze({name: '1024x768', width: 1024, height: 768}),
  Object.freeze({name: '1280x800', width: 1280, height: 800}),
  Object.freeze({name: '1366x768', width: 1366, height: 768}),
  Object.freeze({name: '1440x900', width: 1440, height: 900}),
  Object.freeze({name: '1920x1080', width: 1920, height: 1080}),
]);

export const MOBILE_VIEWPORT = Object.freeze({name: '390x844', width: 390, height: 844});
// 200% zoom on a 1280x800 desktop display yields a 640x400 CSS viewport (WCAG 1.4.10 reflow check).
export const ZOOM_200_VIEWPORT = Object.freeze({name: '640x400-zoom200', width: 640, height: 400});

export function isVerboseBrowserRun(env = process.env, argv = process.argv) {
  return env.ASL_BROWSER_VERBOSE === '1' || env.BROWSER_VERBOSE === '1' || argv.includes('--verbose');
}

export function narrateStep(prefix, stepNumber, totalSteps, action, lookFor) {
  if (!isVerboseBrowserRun()) return;
  console.log(`[${prefix}] STEP ${stepNumber}/${totalSteps} — ${action}`);
  console.log(`[${prefix}]   LOOK FOR: ${lookFor}`);
}

export function currentGitSha() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  } catch {
    return 'unknown';
  }
}

export function attachConsoleTracker(page) {
  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => {
    pageErrors.push(err?.message || String(err));
  });
  return {
    consoleErrors,
    pageErrors,
    snapshot() {
      return {consoleErrors: [...consoleErrors], pageErrors: [...pageErrors]};
    },
  };
}

export async function gotoPage(page, url) {
  await page.goto(url, {waitUntil: 'domcontentloaded', timeout: 30000});
}

export async function measureDocumentOverflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const clientWidth = doc.clientWidth;
    const scrollWidth = doc.scrollWidth;
    const protruding = [];
    if (scrollWidth > clientWidth + 1) {
      for (const el of document.querySelectorAll('body *')) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        // Skip descendants inside an intentional horizontal scroll container.
        let ancestor = el.parentElement;
        let insideScrollBox = false;
        while (ancestor && ancestor !== document.body && ancestor !== doc) {
          const aStyle = getComputedStyle(ancestor);
          if (aStyle.overflowX === 'auto' || aStyle.overflowX === 'scroll' || aStyle.overflowX === 'hidden') {
            insideScrollBox = true;
            break;
          }
          ancestor = ancestor.parentElement;
        }
        if (insideScrollBox) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.right > clientWidth + 2) {
          const id = el.id ? `#${el.id}` : '';
          const cls = typeof el.className === 'string' && el.className.trim()
            ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
            : '';
          protruding.push(`${el.tagName.toLowerCase()}${id}${cls} (right=${Math.round(r.right)}px)`);
          if (protruding.length >= 6) break;
        }
      }
    }
    return {clientWidth, scrollWidth, protruding};
  });
}

export async function assertNoHorizontalOverflow(page, label, {tolerance = 1} = {}) {
  const metrics = await measureDocumentOverflow(page);
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + tolerance,
    `${label}: horizontal overflow detected (${metrics.scrollWidth}px > ${metrics.clientWidth}px)` +
      (metrics.protruding.length ? `; protruding: ${metrics.protruding.join(', ')}` : '')
  );
}

export async function assertControlsWithinViewport(page, selectors, label, {tolerance = 2} = {}) {
  const result = await page.evaluate(({selectors, tolerance}) => {
    const vw = document.documentElement.clientWidth;
    const issues = [];
    for (const selector of selectors) {
      const el = document.querySelector(selector);
      if (!el) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || el.hidden) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) {
        issues.push(`${selector}: zero-sized (${Math.round(r.width)}x${Math.round(r.height)})`);
        continue;
      }
      if (r.left < -tolerance || r.right > vw + tolerance) {
        issues.push(`${selector}: clipped horizontally (left=${Math.round(r.left)}, right=${Math.round(r.right)}, vw=${vw})`);
      }
    }
    return issues;
  }, {selectors, tolerance});
  assert.deepEqual(result, [], `${label}: controls outside viewport bounds`);
}

export async function assertNoPairwiseOverlap(page, pairs, label, {tolerance = 1} = {}) {
  const overlaps = await page.evaluate(({pairs, tolerance}) => {
    const found = [];
    const isVisible = el => {
      if (!el || el.hidden) return false;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    for (const [selA, selB] of pairs) {
      const a = document.querySelector(selA);
      const b = document.querySelector(selB);
      if (!isVisible(a) || !isVisible(b)) continue;
      if (a.contains(b) || b.contains(a)) continue;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const overlapX = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const overlapY = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (overlapX > tolerance && overlapY > tolerance) {
        found.push(`${selA} overlaps ${selB} by ${Math.round(overlapX)}x${Math.round(overlapY)}px`);
      }
    }
    return found;
  }, {pairs, tolerance});
  assert.deepEqual(overlaps, [], `${label}: overlapping controls detected`);
}

export async function assertMinimumInputWidth(page, selector, minWidth, label) {
  const width = await page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (!el || el.hidden) return null;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return null;
    return el.getBoundingClientRect().width;
  }, selector);
  assert.ok(width !== null, `${label}: expected visible input ${selector}`);
  assert.ok(
    width >= minWidth,
    `${label}: input ${selector} is unusably narrow (${Math.round(width)}px < ${minWidth}px)`
  );
}

export async function assertActionableByHitTest(page, selector, label, {minTarget = 24} = {}) {
  const info = await page.evaluate(({sel, minTarget}) => {
    const el = document.querySelector(sel);
    if (!el) return {ok: false, reason: 'element not found'};
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || el.hidden) {
      return {ok: false, reason: 'element is hidden'};
    }
    el.scrollIntoView({block: 'nearest', inline: 'nearest'});
    const r = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    if (r.width === 0 || r.height === 0) return {ok: false, reason: 'zero-sized rect'};
    if (r.width < minTarget || r.height < minTarget) {
      return {ok: false, reason: `target too small (${Math.round(r.width)}x${Math.round(r.height)}px < ${minTarget}px)`};
    }
    if (r.left < -1 || r.right > vw + 1 || r.top < -1 || r.bottom > vh + 1) {
      return {ok: false, reason: `outside viewport (${Math.round(r.left)},${Math.round(r.top)}..${Math.round(r.right)},${Math.round(r.bottom)} in ${vw}x${vh})`};
    }
    const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2));
    const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2));
    const hit = document.elementFromPoint(cx, cy);
    if (!hit) return {ok: false, reason: `elementFromPoint(${Math.round(cx)},${Math.round(cy)}) returned null`};
    if (hit !== el && !el.contains(hit) && !hit.contains(el)) {
      const hitTag = hit.tagName.toLowerCase() + (hit.id ? `#${hit.id}` : '');
      return {ok: false, reason: `obscured at center by ${hitTag}`};
    }
    return {ok: true, width: Math.round(r.width), height: Math.round(r.height)};
  }, {sel: selector, minTarget});
  assert.ok(info.ok, `${label}: ${selector} not actionable (${info.reason})`);
  return info;
}

export async function assertOverlayContained(page, overlaySelector, actionSelectors, label, {minTarget = 24} = {}) {
  const bounds = await page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (!el) return {ok: false, reason: 'overlay not found'};
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || el.hidden) {
      return {ok: false, reason: 'overlay is hidden'};
    }
    const r = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    if (r.width === 0 || r.height === 0) return {ok: false, reason: 'overlay has zero size'};
    if (r.left < -2 || r.right > vw + 2) {
      return {ok: false, reason: `overlay clipped horizontally (left=${Math.round(r.left)}, right=${Math.round(r.right)}, vw=${vw})`};
    }
    if (r.top < -2 || r.bottom > vh + 2) {
      const scrollable = style.overflowY === 'auto' || style.overflowY === 'scroll';
      if (!scrollable) {
        return {ok: false, reason: `overlay clipped vertically (top=${Math.round(r.top)}, bottom=${Math.round(r.bottom)}, vh=${vh})`};
      }
    }
    return {ok: true, rect: {left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height)}};
  }, overlaySelector);
  assert.ok(bounds.ok, `${label}: ${overlaySelector} containment failed (${bounds.reason})`);

  for (const actionSelector of actionSelectors) {
    await assertActionableByHitTest(page, `${overlaySelector} ${actionSelector}`, `${label} action`, {minTarget});
  }
  return bounds.rect;
}

export async function captureDeterministicCheckpoint(page, {
  dir,
  name,
  route,
  viewport,
  allowlistSelectors = [],
  consoleErrors = [],
  pageErrors = [],
}) {
  await mkdir(dir, {recursive: true});
  await page.emulateMedia({reducedMotion: 'reduce'});
  await page.addStyleTag({
    content: '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; caret-color: transparent !important; }',
  });
  const mask = [];
  for (const selector of allowlistSelectors) {
    const loc = page.locator(selector);
    if (await loc.count()) mask.push(loc);
  }
  const file = join(dir, `${name}.png`);
  await page.screenshot({path: file, fullPage: false, animations: 'disabled', ...(mask.length ? {mask} : {})});
  return {
    name,
    route,
    viewport: `${viewport.width}x${viewport.height}`,
    file,
    sha: currentGitSha(),
    capturedAt: new Date().toISOString(),
    allowlistSelectors,
    consoleErrorCount: consoleErrors.length,
    pageErrorCount: pageErrors.length,
  };
}

export async function writeVisualManifest(dir, filename, payload) {
  await mkdir(dir, {recursive: true});
  const path = join(dir, filename);
  await writeFile(path, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  return path;
}
