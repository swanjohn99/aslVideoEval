import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parse} from 'yaml';

for (const file of ['deploy-pages', 'deploy-staging']) {
  test(file + ' separates application builds from the credentialed runner', () => {
    const workflow = parse(readFileSync('.github/workflows/' + file + '.yml', 'utf8'));
    assert.ok(workflow.jobs.build, 'A separate credential-free build job is required');
    assert.ok(!workflow.jobs.build.environment);
    const commands = workflow.jobs.deploy.steps.map(step => step.run || '').join('\n');
    assert.doesNotMatch(commands, /npm run build|vite build|wrangler deploy(?![^\n]*--no-bundle)/);
    assert.match(commands, /deployment-policy\.mjs/);
  });
}
