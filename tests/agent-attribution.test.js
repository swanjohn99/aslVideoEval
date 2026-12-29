import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {
  formatAttributionHeader,
  formatAttributedComment,
  hasAttributionHeader,
  normalizeEnvironment,
  postAttributedComment,
  resolveLocalHostname,
  shortHostname,
} from '../scripts/agent-comment.mjs';

test('formats Cloud headers without ephemeral hostnames and with optional app', () => {
  assert.equal(
    formatAttributionHeader({provider: 'ChatGPT', env: 'Cloud', hostname: 'ephemeral-vm-123'}),
    '**Agent: ChatGPT | Cloud**',
  );
  assert.equal(
    formatAttributionHeader({
      provider: 'Google',
      env: 'cloud',
      app: 'Antigravity',
      getHostname: () => 'should-not-appear',
    }),
    '**Agent: Google | Cloud | Antigravity**',
  );
});

test('formats Local headers with short hostname and optional application', () => {
  assert.equal(
    formatAttributionHeader({
      provider: 'OpenAI',
      env: 'Local',
      app: 'Codex',
      getHostname: () => 'Windows-PC.corp.example.com',
    }),
    '**Agent: OpenAI | Local | Windows-PC | Codex**',
  );
  assert.equal(
    formatAttributionHeader({
      provider: 'Anthropic',
      env: 'Local',
      hostname: 'Mac-M4.local',
      app: 'Claude Code',
    }),
    '**Agent: Anthropic | Local | Mac-M4 | Claude Code**',
  );
  assert.equal(
    formatAttributionHeader({
      provider: 'Google',
      env: 'Local',
      hostname: 'Studio-Mini',
    }),
    '**Agent: Google | Local | Studio-Mini**',
  );
});

test('falls back to Unknown when local hostname is unavailable or unsafe', () => {
  assert.equal(
    formatAttributionHeader({
      provider: 'OpenAI',
      env: 'Local',
      app: 'Codex',
      getHostname: () => { throw new Error('blocked'); },
    }),
    '**Agent: OpenAI | Local | Unknown | Codex**',
  );
  assert.equal(resolveLocalHostname(() => ''), 'Unknown');
  assert.equal(shortHostname('192.168.1.42'), 'Unknown');
  assert.equal(shortHostname('fe80::1'), 'Unknown');
  assert.equal(shortHostname('localhost.localdomain'), 'Unknown');
  assert.equal(shortHostname('user@host'), 'Unknown');
});

test('handles Unknown provider and environment without guessing and rejects invalid env', () => {
  assert.equal(formatAttributionHeader({}), '**Agent: Unknown | Unknown**');
  assert.equal(formatAttributionHeader({provider: '', env: 'Unknown'}), '**Agent: Unknown | Unknown**');
  assert.equal(normalizeEnvironment('UNKNOWN'), 'Unknown');
  assert.throws(() => normalizeEnvironment('Hybrid'), /Invalid environment/);
});

test('preserves multiline Markdown and avoids double attribution', () => {
  const markdown = '## Summary\n\n- Checked `scripts/agent-comment.mjs`\n- Verified offline\n\n```js\nconst ok = true;\n```\n';
  const formatted = formatAttributedComment(markdown, {
    provider: 'Google',
    env: 'Local',
    hostname: 'Mac-M4',
    app: 'Antigravity',
  });
  assert.equal(
    formatted,
    '**Agent: Google | Local | Mac-M4 | Antigravity**\n\n' + markdown,
  );
  assert.equal(hasAttributionHeader(formatted), true);
  assert.equal(
    formatAttributedComment(formatted, {provider: 'OpenAI', env: 'Cloud'}),
    formatted,
  );
  const withLeadingBlank = '\n\n**Agent: ChatGPT | Cloud**\n\nAlready attributed.';
  assert.equal(hasAttributionHeader(withLeadingBlank), true);
  assert.equal(formatAttributedComment(withLeadingBlank, {provider: 'Google', env: 'Cloud'}), withLeadingBlank);
});

test('posts attributed comments to issues and PRs via mocked gh and propagates errors', () => {
  const calls = [];
  const mockExec = (command, args, options) => {
    calls.push({command, args, options});
    return 'https://github.com/swanjohn99/aslVideoEval/issues/680#issuecomment-1\n';
  };

  const result = postAttributedComment({
    targetType: 'issue',
    number: 680,
    repo: 'swanjohn99/aslVideoEval',
    body: 'Line 1\n\nLine 2',
    identity: {provider: 'Google', env: 'Local', hostname: 'Mac-M4', app: 'Antigravity'},
    exec: mockExec,
  });
  assert.match(result, /issuecomment-1/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'gh');
  assert.deepEqual(calls[0].args, [
    'issue', 'comment', '680', '--body-file', '-', '--repo', 'swanjohn99/aslVideoEval',
  ]);
  assert.equal(
    calls[0].options.input,
    '**Agent: Google | Local | Mac-M4 | Antigravity**\n\nLine 1\n\nLine 2',
  );

  postAttributedComment({
    targetType: 'pr',
    number: '701',
    body: 'Ready for review.',
    identity: {provider: 'ChatGPT', env: 'Cloud'},
    exec: mockExec,
  });
  assert.deepEqual(calls[1].args, ['pr', 'comment', '701', '--body-file', '-']);
  assert.equal(calls[1].options.input, '**Agent: ChatGPT | Cloud**\n\nReady for review.');

  assert.throws(() => postAttributedComment({
    targetType: 'issue',
    number: 680,
    body: 'Will fail',
    identity: {provider: 'ChatGPT', env: 'Cloud'},
    exec: () => { throw new Error('gh auth failed'); },
  }), /gh auth failed/);
});

test('CLI formats from --body, stdin, and --body-file offline', () => {
  const inline = spawnSync(
    process.execPath,
    ['scripts/agent-comment.mjs', '--provider', 'ChatGPT', '--env', 'Cloud', '--body', 'Hello world'],
    {encoding: 'utf8'},
  );
  assert.equal(inline.status, 0, inline.stderr);
  assert.equal(inline.stdout, '**Agent: ChatGPT | Cloud**\n\nHello world\n');

  const stdinRun = spawnSync(
    process.execPath,
    ['scripts/agent-comment.mjs', '--provider', 'OpenAI', '--env', 'Local', '--hostname', 'Windows-PC.local', '--app', 'Codex'],
    {input: 'First line\n\nSecond line\n', encoding: 'utf8'},
  );
  assert.equal(stdinRun.status, 0, stdinRun.stderr);
  assert.equal(stdinRun.stdout, '**Agent: OpenAI | Local | Windows-PC | Codex**\n\nFirst line\n\nSecond line\n');

  const dir = mkdtempSync(join(tmpdir(), 'agent-comment-'));
  try {
    const file = join(dir, 'comment.md');
    writeFileSync(file, 'Body from file\n', 'utf8');
    const fileRun = spawnSync(
      process.execPath,
      ['scripts/agent-comment.mjs', '--provider', 'Unknown', '--env', 'Unknown', '--body-file', file],
      {encoding: 'utf8'},
    );
    assert.equal(fileRun.status, 0, fileRun.stderr);
    assert.equal(fileRun.stdout, '**Agent: Unknown | Unknown**\n\nBody from file\n');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }

  const emptyRun = spawnSync(
    process.execPath,
    ['scripts/agent-comment.mjs', '--provider', 'ChatGPT', '--env', 'Cloud', '--body', '   '],
    {encoding: 'utf8'},
  );
  assert.equal(emptyRun.status, 1);
  assert.match(emptyRun.stderr, /non-empty/);
});
