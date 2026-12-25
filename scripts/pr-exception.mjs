import {execFileSync} from 'node:child_process';
import {draftException} from './original-test-exceptions.mjs';

const [flag, reason, ...extra] = process.argv.slice(2);
if (flag !== '--reason' || !reason?.trim() || extra.length)
  throw Error('Usage: npm run pr:exception -- --reason "Why these test changes are required"');
execFileSync('git', ['fetch', 'origin', 'refs/heads/main:refs/remotes/origin/main'], {stdio:'inherit'});
const base = execFileSync('git', ['rev-parse','origin/main'], {encoding:'utf8'}).trim();
console.log('ORIGINAL-TEST-EXCEPTION ' + JSON.stringify(draftException(process.cwd(), base, reason)));
