import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Exercise the actual page callback with the real catalog and shared impact policy.
// Stub unrelated browser services and the database in this isolated Node test process.
test('Library deletion preview reads only active saved classes for this teacher and closes on failure', async t => {
  const linked = id => ({id, units: [{items: [{id: id + '-task', type: 'assignment', library_id: 'source'}]}]});
  const classes = {
    active: {saved: linked('saved'), working: linked('working')},
    inactive: {active: 0, saved: linked('inactive')},
    draft: {working: linked('draft')},
  };
  let failed = false, closed = 0;
  const mounted = Promise.withResolvers();
  const host = {querySelector: () => ({prepend(){}, append(){}}), classList: {toggle(){}}};
  Object.assign(globalThis, {
    location: {search: '?type=assignment', origin: 'https://example.invalid'},
    window: {addEventListener(){}},
    document: {getElementById: () => host, createElement: () => ({})},
    localStorage: {setItem(){}},
    mountLibrary: (_host, options) => { mounted.resolve(options); return {}; },
    openClasses(namespace) {
      assert.equal(namespace.accountId, 'teacher');
      assert.equal(namespace.fixture, 'basic');
      return {
        async readAll() { if (failed) throw Error('read failed'); return {classes}; },
        close() { closed++; },
      };
    },
  });
  const doubles = {
    'background-activity-ui.js': 'export function mountBackgroundActivity(){}',
    'library-background-sync.js': 'export async function syncLibraryClasses(){}',
    'library-workspace.js': 'export const libraryLockPrefix=()=>"", createLibraryWorkspace=({canWrite})=>({isReadOnly:()=>!canWrite()});',
    'workspace-store.js': `export * from '${new URL('../../web/classes-data/workspace-store.js?real', import.meta.url)}'; export const createIndexedClassStorage=globalThis.openClasses;`,
    'active-app-session.js': 'export const createActiveAppSession=()=>({acquire:()=>true,snapshot:()=>({active:true,state:"active"})}), mountActiveAppNotice=null;',
    'offline-shell.js': 'export function registerLibraryOffline(){}',
    'release-guard.js': 'export const refreshWithReleaseCheck=fn=>fn();',
    'class-library-ui.js': 'export const mountClassLibrary=globalThis.mountLibrary;',
    'teaching-library.js?v=20261127-extra-options': 'export const createTeachingLibrary=null;',
    'cloudflare-storage.js': 'export class CloudflareStorage {setUser(){}}',
    'submission-settings.js': 'export const getAccountStatus=()=>({user:{id:"teacher"}});',
    'account-menu.js': 'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js': 'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'response-library-adapter.js': 'export const createStandaloneResponseRequest=null;',
    'studio-tab.js': 'export const bindStudioLink=null, canNavigateExistingStudioTab=null, openStudioTab=null;',
  };
  const hooks = registerHooks({resolve(url, context, next) {
    const source = doubles[url.split('/').at(-1)];
    return source ? {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source)} : next(url, context);
  }});
  t.after(() => hooks.deregister());
  await import('../../web/library-page.js');
  const {deletionImpact,workspace,catalog} = await mounted.promise;
  assert.equal(workspace.isReadOnly(), false);
  for (const type of ['class','unit','lesson']) assert.equal(catalog.workspace(type).isReadOnly(), true);
  assert.deepEqual(await deletionImpact('source'), {
    class_count: 1, assignment_occurrence_count: 1,
    affected_class_ids: ['saved'], affected_occurrence_ids: ['saved-task'],
  });
  assert.equal(closed, 1);
  failed = true;
  await assert.rejects(deletionImpact('source'), /read failed/);
  assert.equal(closed, 2);
});

test('catalog opens an owned Library assignment in Studio and refuses linked copies', async () => {
  const {libraryStudioUrl} = await import('../../web/classes-data/library-catalog.js');
  const entry = {id: 'source', library_type: 'assignment'};
  const url = new URL(libraryStudioUrl(entry), 'https://example.invalid');
  assert.equal(url.pathname, '/studio');
  assert.equal(url.searchParams.get('library_entry'), entry.id);
  assert.equal(url.searchParams.get('library_node'), entry.id);
  assert.equal(url.searchParams.get('tab'), 'assignments');
  assert.equal(libraryStudioUrl(entry, {type: 'assignment', library_id: entry.id}), null);
});
