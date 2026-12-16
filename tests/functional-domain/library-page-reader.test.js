import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

test('Library page mounts a contended reader, authorizes saved reads and refuses Studio handoff',async t=>{
  const mounted=Promise.withResolvers(),events=new Map();
  let active=false,preflights=0,syncs=0,options,allowed=true;
  const node=()=>({classList:{toggle(){}},querySelector:()=>({prepend(){},append(){}}),append(){}});
  const host=node();
  Object.assign(globalThis,{
    location:{search:'?type=assignment',origin:'https://example.invalid',reload(){assert.fail('unexpected reload');}},
    window:{addEventListener(name,fn){events.set(name,fn);}},
    document:{getElementById:()=>host,createElement:node},
    localStorage:{setItem(){},getItem:()=> 'teacher'},
    pageReaderFixture:{
      mount:(_host,config)=>{mounted.resolve(config);return {};},
      catalog:config=>{options=config;return {workspace:type=>({isReadOnly:()=>!config.canWrite(type)}),cachedDeletionImpact(){},close(){}};},
      session:()=>({acquire:async()=>false,snapshot:()=>({active,state:active?'active':'blocked'}),release(){active=false;}}),
      sync:async()=>{syncs++;},
      preflight:async()=>{preflights++;active=false;return true;},
      status:async()=>({user:{id:allowed?'teacher':'different'}})
    }
  });
  t.after(()=>delete globalThis.pageReaderFixture);
  const doubles={
    'background-activity-ui.js':'export function mountBackgroundActivity(){}',
    'library-background-sync.js':'export const syncLibraryClasses=globalThis.pageReaderFixture.sync;',
    'library-workspace.js':'export const libraryLockPrefix=()=>"";',
    'library-catalog.js':'export const createLibraryCatalog=globalThis.pageReaderFixture.catalog;',
    'active-app-session.js':'export const createActiveAppSession=globalThis.pageReaderFixture.session, mountActiveAppNotice=()=>{throw Error("blocked notice must not mount");};',
    'offline-shell.js':'export function registerLibraryOffline(){}',
    'release-guard.js':'export const refreshWithReleaseCheck=fn=>fn();',
    'class-library-ui.js':'export const mountClassLibrary=globalThis.pageReaderFixture.mount;',
    'teaching-library.js?v=20261127-extra-options':'export const createTeachingLibrary=null;',
    'cloudflare-storage.js':'export class CloudflareStorage {setUser(){}}',
    'submission-settings.js':'export const getAccountStatus=globalThis.pageReaderFixture.status;',
    'account-menu.js':'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js':'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'response-library-adapter.js':'export const createStandaloneResponseRequest=null;',
    'studio-tab.js':'export const bindStudioLink=null,canNavigateExistingStudioTab=globalThis.pageReaderFixture.preflight,openStudioTab=()=>{throw Error("reader launched Studio");};'
  };
  const hooks=registerHooks({resolve(url,context,next){
    const source=doubles[url.split('/').at(-1)];
    return source?{shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)}:next(url,context);
  }});
  t.after(()=>hooks.deregister());
  await import('../../web/library-page.js');
  const config=await mounted.promise;
  assert.equal(config.workspace.isReadOnly(),true);
  assert.equal(options.canExport(),false);
  assert.equal(await options.authorize(false),true);
  assert.equal(syncs,0);
  await assert.rejects(config.onOpenStudio('/studio?edit=1'),/read-only/);
  assert.equal(preflights,0);
  active=true;
  await assert.rejects(config.onOpenStudio('/studio?edit=1'),/read-only/);
  assert.equal(preflights,1);
  assert.equal(syncs,0);
});
