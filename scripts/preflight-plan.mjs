// Interpret a small set of CI commands as argv. Never evaluate workflow shell text.
export function argumentsFor(command, base) {
  const npm = /^npm run ((?:test|quality|check|build):[\w:-]+)( -- "\$BASE")?$/.exec(command);
  if (npm) return [process.env.npm_execpath, 'run', '--silent', npm[1], ...(npm[2] ? ['--', base] : [])];
  if (command === 'node scripts/red-green.mjs "$BASE"') return ['scripts/red-green.mjs', base];
  if (command === 'node scripts/coverage/browser-behaviors.mjs' ||
      /^node --test( tests\/[\w./*-]+\.test\.[cm]?js)+$/.test(command)) {
    return command.split(' ').slice(1);
  }
  throw Error('Unsupported preflight command: ' + command);
}

export function requiredJobs(workflow) {
  return workflow.jobs.gate.needs.filter(name => name !== 'verify-preflight');
}

function steps(job) {
  return job.steps.flatMap(({run}) => {
    if (!run || run === 'npm ci' || run.startsWith('cat ') && run.endsWith('>> "$GITHUB_STEP_SUMMARY"')) return [];
    if (run === 'npm run "quality:$TOOL" -- "$BASE" > "$RUNNER_TEMP/quality-report.log" 2>&1') {
      return job.strategy.matrix.tool.map(tool => `npm run quality:${tool} -- "$BASE"`);
    }
    return run.split(' && ');
  });
}

export function originalPlan(workflow, originalCommands) {
  const result = new Map();
  for (const suite of workflow.jobs['original-tests'].strategy.matrix.suite) {
    const commands = originalCommands(workflow, suite);
    result.set(suite, commands.filter(run => !run.startsWith('npx playwright install --with-deps ')));
  }
  return result;
}

export function plan(workflow, originalCommands) {
  const {jobs} = workflow;
  const result = originalPlan(workflow, originalCommands);
  for (const name of requiredJobs(workflow)) {
    if (result.has(name) || name === 'original-tests') continue;
    if (name === 'red-green') {
      result.set(name, ['node scripts/red-green.mjs "$BASE"']);
      continue;
    }
    if (!['lint-architecture', 'static', 'fixtures', 'coverage', 'mutation', 'build'].includes(name)) {
      throw Error('Unmapped mandatory job: ' + name);
    }
    result.set(name, steps(jobs[name]));
  }
  for (const commands of result.values()) {
    for (const command of commands) argumentsFor(command, 'BASE');
  }
  return result;
}
