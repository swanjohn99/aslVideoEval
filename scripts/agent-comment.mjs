import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {hostname as osHostname} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const ENVIRONMENTS = new Map([
  ['cloud', 'Cloud'],
  ['local', 'Local'],
  ['unknown', 'Unknown'],
]);

const ATTRIBUTION_LINE = /^(?:\uFEFF)?(?:[ \t]*\r?\n)*\*\*Agent:\s+[^|\r\n]+(?:\s*\|\s*[^|\r\n]+){1,3}\*\*[ \t]*(?:\r?\n|$)/;
const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function cleanField(value, label) {
  if (value == null) return '';
  const text = String(value).trim();
  if (!text) return '';
  if (/[\r\n|]/.test(text) || text.includes('**')) {
    throw new Error(`${label} must be a single line without "|" or "**".`);
  }
  return text.replace(/\s+/g, ' ');
}

export function normalizeEnvironment(value) {
  if (value == null || String(value).trim() === '') return 'Unknown';
  const normalized = ENVIRONMENTS.get(String(value).trim().toLowerCase());
  if (!normalized) {
    throw new Error(`Invalid environment "${value}". Expected Cloud, Local, or Unknown.`);
  }
  return normalized;
}

export function shortHostname(raw) {
  if (raw == null) return 'Unknown';
  const trimmed = String(raw).trim();
  if (!trimmed) return 'Unknown';
  if (trimmed.toLowerCase() === 'unknown' || trimmed.toLowerCase() === 'localhost') return 'Unknown';
  if (IPV4_PATTERN.test(trimmed) || /[:/\\@\r\n|]/.test(trimmed) || trimmed.includes('**')) return 'Unknown';
  const short = trimmed.split('.')[0].trim();
  if (!short || short.toLowerCase() === 'localhost') return 'Unknown';
  return short;
}

export function resolveLocalHostname(getHostname = osHostname) {
  try {
    return shortHostname(getHostname());
  } catch {
    return 'Unknown';
  }
}

export function formatAttributionHeader({
  provider = 'Unknown',
  env = 'Unknown',
  hostname,
  app,
  getHostname = osHostname,
} = {}) {
  const normalizedProvider = cleanField(provider, 'Provider') || 'Unknown';
  const normalizedEnv = normalizeEnvironment(env);
  const segments = [normalizedProvider, normalizedEnv];

  if (normalizedEnv === 'Local') {
    const resolvedHost = hostname !== undefined
      ? shortHostname(hostname)
      : resolveLocalHostname(getHostname);
    segments.push(resolvedHost);
  }

  const normalizedApp = cleanField(app, 'Application');
  if (normalizedApp) segments.push(normalizedApp);

  return `**Agent: ${segments.join(' | ')}**`;
}

export function hasAttributionHeader(body) {
  return typeof body === 'string' && ATTRIBUTION_LINE.test(body);
}

export function formatAttributedComment(body, identity = {}) {
  if (typeof body !== 'string' || !body.trim()) {
    throw new Error('Comment body must be non-empty.');
  }
  if (hasAttributionHeader(body)) return body;
  return `${formatAttributionHeader(identity)}\n\n${body}`;
}

export function postAttributedComment({
  targetType,
  number,
  repo,
  body,
  identity,
  exec = execFileSync,
}) {
  if (targetType !== 'issue' && targetType !== 'pr') {
    throw new Error(`Invalid target type "${targetType}". Expected "issue" or "pr".`);
  }
  const id = String(number ?? '').trim();
  if (!/^[1-9]\d*$/.test(id)) {
    throw new Error(`Invalid ${targetType} number "${number}".`);
  }
  const formatted = formatAttributedComment(body, identity);
  const args = [targetType, 'comment', id, '--body-file', '-'];
  if (repo) args.push('--repo', cleanField(repo, 'Repository'));
  return exec('gh', args, {
    input: formatted,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function readInputBody({body, bodyFile}) {
  if (body !== undefined && bodyFile !== undefined) {
    throw new Error('Specify either --body or --body-file, not both.');
  }
  if (body !== undefined) return body;
  if (bodyFile !== undefined) {
    return bodyFile === '-' ? readFileSync(0, 'utf8') : readFileSync(bodyFile, 'utf8');
  }
  if (!process.stdin.isTTY) return readFileSync(0, 'utf8');
  throw new Error('Provide a comment body via --body, --body-file, or stdin.');
}

const USAGE = `Usage:
  node scripts/agent-comment.mjs --provider <name> --env <Cloud|Local|Unknown> [options]

Options:
  --provider <name>         Provider identity (e.g. OpenAI, Google, Anthropic, Unknown)
  --env, --environment <v>  Execution environment: Cloud, Local, or Unknown
  --app <name>              Optional agent application (e.g. Codex, Antigravity, Claude Code)
  --hostname <name>         Optional short hostname override (used only when --env Local)
  --body <text>             Comment body text
  --body-file <path|->      Read comment body from a file or "-" for stdin
  --issue <number>          Post attributed comment to a GitHub issue via gh
  --pr <number>             Post attributed comment to a GitHub PR via gh
  --repo <owner/name>       Optional GitHub repository passed to gh
  --format-only             Print formatted comment to stdout without posting
  -h, --help                Show this help message`;

export function runCli(argv = process.argv.slice(2), {exec = execFileSync, getHostname = osHostname} = {}) {
  const {values} = parseArgs({
    args: argv,
    strict: true,
    options: {
      provider: {type: 'string'},
      env: {type: 'string'},
      environment: {type: 'string'},
      app: {type: 'string'},
      hostname: {type: 'string'},
      body: {type: 'string'},
      'body-file': {type: 'string'},
      issue: {type: 'string'},
      pr: {type: 'string'},
      repo: {type: 'string'},
      'format-only': {type: 'boolean', default: false},
      help: {type: 'boolean', short: 'h', default: false},
    },
  });

  if (values.help) {
    console.log(USAGE);
    return 0;
  }

  if (values.env && values.environment) {
    throw new Error('Specify either --env or --environment, not both.');
  }
  if (values.issue && values.pr) {
    throw new Error('Specify either --issue or --pr, not both.');
  }

  const body = readInputBody({body: values.body, bodyFile: values['body-file']});
  const identity = {
    provider: values.provider ?? 'Unknown',
    env: values.env ?? values.environment ?? 'Unknown',
    hostname: values.hostname,
    app: values.app,
    getHostname,
  };

  if (values['format-only'] || (!values.issue && !values.pr)) {
    process.stdout.write(formatAttributedComment(body, identity));
    if (!body.endsWith('\n')) process.stdout.write('\n');
    return 0;
  }

  const targetType = values.issue ? 'issue' : 'pr';
  const number = values.issue || values.pr;
  const output = postAttributedComment({
    targetType,
    number,
    repo: values.repo,
    body,
    identity,
    exec,
  });
  if (output) process.stdout.write(output);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runCli();
  } catch (error) {
    const detail = error.stderr ? `\n${String(error.stderr).trim()}` : '';
    console.error(`${error.message}${detail}`);
    process.exitCode = 1;
  }
}
