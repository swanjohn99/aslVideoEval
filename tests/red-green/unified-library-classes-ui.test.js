import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const message = 'RED-GREEN: Instructional Libraries must use shared hierarchy-ui and library-classes-controller modules with unified Classes shell';

test('Instructional Libraries share Classes hierarchy UI and controller modules', async () => {
  let hierarchyMod, controllerMod;
  try {
    hierarchyMod = await import('../../web/classes-data/hierarchy-ui.js');
    controllerMod = await import('../../web/classes-data/library-classes-controller.js');
  } catch (error) {
    assert.fail(`${message}\n${error.message}`);
  }
  assert.equal(typeof hierarchyMod.createRowMenu, 'function', message);
  assert.equal(typeof hierarchyMod.createAddNodeMenu, 'function', message);
  assert.equal(typeof controllerMod.mountLibraryClassesView, 'function', message);
  const libraryHtml = readFileSync(new URL('../../web/library.html', import.meta.url), 'utf8');
  assert.ok(libraryHtml.includes('classes-workspace.css'), message);
  assert.ok(libraryHtml.includes('classes-node-editor-template'), message);
});
