import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceSyncMaxAge} from '../../web/studio-live-sync.js';

test('explicit workspace startup refreshes immediately while passive focus retains its cooldown',()=>{
  for(const reason of ['startup','manual','sync','broadcast']) assert.equal(workspaceSyncMaxAge(reason,45000),0,reason);
  for(const reason of ['focus','visibility']) assert.equal(workspaceSyncMaxAge(reason,45000),45000,reason);
});
