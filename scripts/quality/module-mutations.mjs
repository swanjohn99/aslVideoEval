import {writeFileSync} from 'node:fs';
import {runPilot} from '../../tests/mutation/pilot.mjs';

const schedule = 'shared/classes-data/scheduling.js';
const organizer = 'web/class-organization.js';
const catalog = [
  ['exclusive-start', schedule, 'now<start', 'now<=start'],
  ['inclusive-close', schedule, 'now>=cutoff', 'now>cutoff'],
  ['extend-manual-close', schedule, 'min(scheduled,stored)', 'max(scheduled,stored)'],
  ['accept-draft-filter', organizer, 'allowed.includes(s)', 'true'],
  ['ignore-favorites', organizer, 'favoritesOnly:selection.favoritesOnly', 'favoritesOnly:false'],
  ['reverse-sort', organizer, 'sign*cmp', '-sign*cmp']
].map(([id, file, from, to]) => ({id, file, from, to}));

const report = runPilot({catalog, testFile: 'tests/functional-domain/module-decisions.test.js'});
writeFileSync(process.argv[2], JSON.stringify(report, null, 2));
console.log(report.mutants.map(({id, outcome}) => ({id, outcome})), report.counts);
if (!report.passed || report.counts.killed !== catalog.length) process.exitCode = 1;
