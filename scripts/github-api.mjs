import {execFileSync} from 'node:child_process';

export function api(endpoint, paginate = false) {
  const args = ['api', endpoint];
  if (paginate) args.push('--paginate', '--slurp');
  return JSON.parse(execFileSync('gh', args, {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024}));
}
