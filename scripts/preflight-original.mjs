import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {originalPlan} from './preflight-plan.mjs';

export async function replay(base, workflow, check, execute) {
  const parent = mkdtempSync(join(tmpdir(), 'preflight-original-'));
  const cwd = join(parent, 'original');
  const runner = join(parent, 'original-test-integrity.mjs');
  try {
    writeFileSync(runner, execFileSync('git', ['show', base + ':scripts/original-test-integrity.mjs']));
    if (!check('original-prepare', process.execPath, [runner, 'prepare', base, cwd])) return;
    if (!check('original-install', process.execPath, [process.env.npm_execpath, 'ci', '--no-audit', '--no-fund'], cwd)) return;
    const {originalCommands} = await import(pathToFileURL(runner).href);
    execute(originalPlan(workflow(cwd), originalCommands), cwd);
  } finally {
    if (existsSync(join(cwd, '.git'))) execFileSync('git', ['worktree', 'remove', '--force', cwd]);
    rmSync(parent, {recursive: true, force: true});
  }
}
