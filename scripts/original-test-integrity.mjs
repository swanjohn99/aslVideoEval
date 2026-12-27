import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const roots = ['web', 'shared', 'cloudflare', 'help-articles', 'migrations-personal', 'extension',
  'slide-recorder/src', 'slide-recorder/index.html', 'wrangler.jsonc'];
const exclusions = [':(exclude,glob)**/*.test.*', ':(exclude,glob)**/*.spec.*',
  ':(exclude,glob)**/tests/**', ':(exclude)slide-recorder/src/test'];
const suites = ['acceptance', 'policies', 'tests', 'browser', 'comment-sync',
  'media', 'offline', 'classroom', 'accessibility'];
const mappedBrowserCommand = 'node scripts/coverage/browser-behaviors.mjs';
const allowedPreflightSkip = "${{ needs.verify-preflight.outputs.skip_heavy != 'true' }}";

function git(cwd, args, input) {
  return execFileSync('git', args, {cwd, input, maxBuffer: 32 * 1024 * 1024});
}

export function prepareOriginal(repo, base, destination) {
  const sha = git(repo, ['rev-parse', '--verify', base + '^{commit}']).toString().trim();
  const candidate = git(repo, ['rev-parse', 'HEAD']).toString().trim();
  git(repo, ['merge-base', '--is-ancestor', sha, candidate]);
  const paths = git(repo, ['diff', '--name-only', '--no-renames', '-z', sha, candidate, '--', ...roots, ...exclusions]);
  git(repo, ['worktree', 'add', '--detach', destination, sha]);
  if (paths.length) {
    git(destination, ['--literal-pathspecs', 'restore', '--source=' + candidate, '--staged', '--worktree',
      '--pathspec-from-file=-', '--pathspec-file-nul'], paths);
  }
  console.log(JSON.stringify({base: sha, candidate, overlaidPaths: paths.toString().split('\0').filter(Boolean)}, null, 2));
}

export function originalCommands(workflow, suite) {
  if (!suites.includes(suite)) throw Error('Unknown original suite: ' + suite);
  const job = workflow.jobs?.[suite];
  if (!job || (job.if && job.if !== allowedPreflightSkip) || job['continue-on-error'] || !Array.isArray(job.steps)) {
    throw Error('Missing or conditional original suite: ' + suite);
  }
  const commands = [];
  for (const step of job.steps) {
    if (!step.run) continue;
    if (step.if || step['continue-on-error'] || step.env || step['working-directory'] || step.shell) {
      throw Error('Unsupported original step configuration: ' + suite);
    }
    if (step.run === 'npm ci') continue;
    if (step.run !== mappedBrowserCommand &&
        !/^(?:npm run (?:test:|check:)|node --test |npx playwright install --with-deps )/.test(step.run)) {
      throw Error('Unsupported original command: ' + step.run);
    }
    commands.push(step.run);
  }
  if (!commands.some(command => /^(?:npm run test:|node --test )/.test(command))) {
    throw Error('No original tests selected: ' + suite);
  }
  return commands;
}

export function originalExecutionCommand(command) {
  return command === mappedBrowserCommand ? mappedBrowserCommand + ' --original-overlay' : command;
}

async function runOriginal(suite) {
  const {parse} = await import('yaml');
  const workflow = parse(readFileSync('.github/workflows/pr-acceptance.yml', 'utf8'));
  for (const command of originalCommands(workflow, suite)) {
    const execution = originalExecutionCommand(command);
    console.log('Original command: ' + execution);
    execFileSync('bash', ['-e', '-o', 'pipefail', '-c', execution], {stdio: 'inherit'});
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [mode, arg, destination] = process.argv.slice(2);
  if (mode === 'prepare' && arg && destination) prepareOriginal(process.cwd(), arg, resolve(destination));
  else if (mode === 'run' && arg) await runOriginal(arg);
  else throw Error('Usage: original-test-integrity.mjs prepare BASE DESTINATION | run SUITE');
}
