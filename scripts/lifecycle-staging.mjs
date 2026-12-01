import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';

const mode=process.argv[2]||'status';
if(!['status','maintenance'].includes(mode))throw new Error('Automatic legacy activation was retired. Use lifecycle-rollout.mjs preview --environment staging after verifying the complete release; see docs/lifecycle-rollout.md.');
const result=spawnSync(process.execPath,[resolve('scripts/lifecycle-rollout.mjs'),mode,'--environment','staging'],{stdio:'inherit',env:process.env});
if(result.error)throw result.error;
process.exitCode=result.status??1;
