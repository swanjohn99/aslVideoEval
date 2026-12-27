// This local diagnostic has no receipt writer or deployment action.
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';
import {changedSyntaxFiles} from './prototype-policy.mjs';
import {plan, requiredJobs} from './preflight-plan.mjs';
import {originalCommands} from './original-test-integrity.mjs';

const git = (...args) => execFileSync('git',args,{encoding:'utf8',maxBuffer:32*1024*1024});
const workflow = '.github/workflows/pr-acceptance.yml';

function comparePlans(base) {
  const before = parse(git('show',base+':'+workflow));
  const after = parse(readFileSync(workflow,'utf8'));
  const previous = plan(before,originalCommands);
  const next = plan(after,originalCommands);
  for (const job of requiredJobs(before)) {
    if (!requiredJobs(after).includes(job)) throw Error('Missing mandatory group: '+job);
  }
  for (const [name,commands] of previous) {
    if (!next.has(name)) throw Error('Missing validation suite: '+name);
    if (JSON.stringify(next.get(name)) !== JSON.stringify(commands))
      console.log('Review changed suite:',name,commands,'=>',next.get(name));
  }
  console.log('Planned acceptance groups:',requiredJobs(after).join(', '));
}

export function validateTooling() {
  const base = git('merge-base','origin/main','HEAD').trim();
  git('diff','--check',base,'--');
  const paths = git('diff','--name-only','--no-renames','-z',base,'--') +
    git('ls-files','--others','--exclude-standard','-z');
  for (const path of paths.split('\0').filter(Boolean)) {
    if (!/^(?:scripts\/|config\/|tests\/|docs\/|\.github\/workflows\/|(?:package(?:-lock)?\.json|AGENTS\.md|CODEMAP\.md|README\.md|eslint\.config\.js)$)/.test(path))
      throw Error('Outside CI tooling scope: '+path);
  }
  const workflows = git('ls-files','--cached','--others','--exclude-standard','-z','--','.github/workflows');
  for (const path of workflows.split('\0').filter(file => /\.ya?ml$/.test(file))) {
    const source = parse(readFileSync(path,'utf8'));
    if (!source?.on || !source.jobs) throw Error('Missing triggers or jobs: '+path);
  }
  for (const file of changedSyntaxFiles(base))
    execFileSync(process.execPath,['--check','./'+file],{stdio:'inherit'});
  comparePlans(base);
  console.log('CI tooling checks passed locally. No acceptance receipt.');
}
