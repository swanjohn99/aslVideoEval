import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

function evaluateActionsIf(expression, event) {
  assert.equal(typeof expression, 'string', 'prototype job must define an if expression');
  assert.doesNotMatch(expression, /\$\{\{/, 'job-level if must not wrap in ${{ }}');
  assert.doesNotMatch(expression, /\bcommits\b/, 'job-level if must inspect only head_commit, not earlier commits');
  const message = event?.head_commit?.message ?? '';
  const terms = expression.split('||').map(part => part.trim()).filter(Boolean);
  assert.ok(terms.length >= 1, 'expected at least one conditional term');
  return terms.some(term => {
    const match = term.match(
      /^contains\(format\('([\s\S]*?)',\s*github\.event\.head_commit\.message\),\s*'([\s\S]*?)'\)$/
    );
    assert.ok(match, 'unexpected job-level if term: ' + term);
    const [, template, needle] = match;
    const formatted = template.replaceAll('{0}', String(message));
    return formatted.toLowerCase().includes(needle.toLowerCase());
  });
}

test('prototype-preflight job-level if gates all steps including policy verification on exact tip trailer', () => {
  const workflow = parse(readFileSync('.github/workflows/prototype-preflight.yml', 'utf8'));
  assert.deepEqual(Object.keys(workflow.jobs), ['prototype'], 'only one job so zero runners allocate when skipped');
  assert.deepEqual(workflow.concurrency, {group: 'prototype-preflight', 'cancel-in-progress': true});
  const condition = workflow.jobs.prototype.if;

  const shouldRun = [
    {
      label: 'exact trailer at end of tip commit (LF, no trailing newline)',
      event: {head_commit: {message: 'PROTOTYPE(#527): test\n\nPrototype-Validation: hosted'}}
    },
    {
      label: 'exact trailer at end of tip commit (LF, trailing newline)',
      event: {head_commit: {message: 'PROTOTYPE(#527): test\n\nPrototype-Validation: hosted\n'}}
    },
    {
      label: 'exact trailer as sole line of tip commit',
      event: {head_commit: {message: 'Prototype-Validation: hosted'}}
    },
    {
      label: 'exact trailer followed by another trailer',
      event: {head_commit: {message: 'PROTOTYPE(#527): test\n\nPrototype-Validation: hosted\nCo-authored-by: Bot <bot@example.invalid>\n'}}
    },
    {
      label: 'exact trailer with CRLF line endings and trailing CRLF',
      event: {head_commit: {message: 'PROTOTYPE(#527): test\r\n\r\nPrototype-Validation: hosted\r\n'}}
    },
    {
      label: 'exact trailer with CRLF line endings without trailing CRLF',
      event: {head_commit: {message: 'PROTOTYPE(#527): test\r\n\r\nPrototype-Validation: hosted'}}
    }
  ];

  for (const {label, event} of shouldRun) {
    assert.equal(evaluateActionsIf(condition, event), true, 'expected hosted run for: ' + label);
  }

  const shouldSkip = [
    {
      label: 'PC/VM single commit without trailer',
      event: {head_commit: {message: 'PROTOTYPE(#527): local preflight already ran'}}
    },
    {
      label: 'PC/VM multi-commit push without trailer',
      event: {
        commits: [{message: 'first'}, {message: 'second'}],
        head_commit: {message: 'second'}
      }
    },
    {
      label: 'trailer only on non-tip commit in multi-commit push',
      event: {
        commits: [
          {message: 'earlier\n\nPrototype-Validation: hosted'},
          {message: 'tip commit without trailer'}
        ],
        head_commit: {message: 'tip commit without trailer'}
      }
    },
    {
      label: 'substring suffix trailer',
      event: {head_commit: {message: 'feat: test\n\nPrototype-Validation: hosted-no'}}
    },
    {
      label: 'extra trailing token on trailer line',
      event: {head_commit: {message: 'feat: test\n\nPrototype-Validation: hosted extra'}}
    },
    {
      label: 'prefixed trailer key',
      event: {head_commit: {message: 'feat: test\n\nX-Prototype-Validation: hosted'}}
    },
    {
      label: 'leading spaces on trailer line',
      event: {head_commit: {message: 'feat: test\n\n  Prototype-Validation: hosted'}}
    },
    {
      label: 'trailing spaces on trailer line',
      event: {head_commit: {message: 'feat: test\n\nPrototype-Validation: hosted  '}}
    },
    {
      label: 'missing space after colon',
      event: {head_commit: {message: 'feat: test\n\nPrototype-Validation:hosted'}}
    },
    {
      label: 'double space after colon',
      event: {head_commit: {message: 'feat: test\n\nPrototype-Validation:  hosted'}}
    },
    {
      label: 'trailer embedded inside prose sentence',
      event: {head_commit: {message: 'Mention Prototype-Validation: hosted in body'}}
    },
    {
      label: 'main merged into prototype without trailer',
      event: {head_commit: {message: "Merge branch 'main' into prototype"}}
    },
    {
      label: 'missing or null head_commit',
      event: {head_commit: null}
    }
  ];

  for (const {label, event} of shouldSkip) {
    assert.equal(evaluateActionsIf(condition, event), false, 'expected skip for: ' + label);
  }
});

test('prototype deployment workflows remain independent of the hosted validation trailer', () => {
  for (const file of [
    '.github/workflows/prototype-deployment-request.yml',
    '.github/workflows/deploy-prototype.yml'
  ]) {
    const content = readFileSync(file, 'utf8');
    assert.doesNotMatch(content, /Prototype-Validation|prototype-preflight/, file + ' must stay independent');
  }
});

test('AGENTS.md and docs/testing-strategy.md document opt-in trailer and skipped-is-not-validated verification', () => {
  const agents = readFileSync('AGENTS.md', 'utf8');
  const strategy = readFileSync('docs/testing-strategy.md', 'utf8');
  assert.doesNotMatch(agents, /The same list runs on prototype pushes/i);
  assert.match(agents, /Prototype-Validation: hosted/);
  assert.match(strategy, /Prototype-Validation: hosted/);
  assert.match(strategy, /gh run list --workflow prototype-preflight\.yml --commit/);
  assert.match(strategy, /skipped[\s\S]{0,80}not validated/i);
});
