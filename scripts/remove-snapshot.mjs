import {lstatSync, rmSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';

export function removeSnapshot(root, snapshot = root) {
  const modules = join(snapshot, 'node_modules');
  if (lstatSync(modules, {throwIfNoEntry:false})?.isSymbolicLink()) unlinkSync(modules);
  rmSync(root, {recursive:true, force:true});
}
