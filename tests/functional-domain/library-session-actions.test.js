import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';

test('Library startup waits for a real lock and Studio rejects ownership lost during navigation',async t=>{
  let retry,options,policy,active=false;
  const host={querySelector:()=>host,prepend(){},append(){},remove(){},classList:{toggle(){}}};
  Object.assign(globalThis,{
    window:{addEventListener(){}},location:{search:'?type=lesson'},
    document:{getElementById:()=>host,createElement:()=>host},localStorage:{setItem(){}},
    fixture:{
      session:{acquire:async()=>false,snapshot:()=>({state:'unsupported',active})},
      notice:config=>({start(){retry=config.onReady;}}),
      catalog:config=>{policy=config;return {workspace:()=>({})};},
      mount:(_,config)=>{options=config;},
      navigate:async()=>{active=false;return true;}
    }
  });
  const doubles={
    'background-activity-ui.js':'export function mountBackgroundActivity(){}',
    'library-background-sync.js':'export async function syncLibraryClasses(){}',
    'library-catalog.js':'export const createLibraryCatalog=fixture.catalog;',
    'active-app-session.js':'export const createActiveAppSession=()=>fixture.session,mountActiveAppNotice=fixture.notice;',
    'offline-shell.js':'export function registerLibraryOffline(){}',
    'release-guard.js':'export const refreshWithReleaseCheck=fn=>fn();',
    'class-library-ui.js':'export const mountClassLibrary=fixture.mount;',
    'teaching-library.js?v=20261127-extra-options':'export const createTeachingLibrary=null;',
    'cloudflare-storage.js':'export class CloudflareStorage {setUser(){}}',
    'submission-settings.js':'export const getAccountStatus=()=>({user:{id:"teacher"}});',
    'account-menu.js':'export const mountAccountMenu=()=>({setUser(){}});',
    'lifecycle-app-gate.js':'export const runGuardedLifecycleApp=({initialize})=>initialize();',
    'studio-tab.js':'export const bindStudioLink=null,canNavigateExistingStudioTab=fixture.navigate,openStudioTab=null;'
  };
  const hooks=registerHooks({resolve(url,context,next){
    const source=context.parentURL?.endsWith('/library-page.js')&&doubles[url.split('/').at(-1)];
    return source?{shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)}:next(url,context);
  }});
  t.after(()=>hooks.deregister());
  await import('../../web/library-page.js');
  await settle();
  assert.equal(options,undefined);
  active=true;
  await retry();
  assert.equal(await policy.authorize(false),true);
  assert.equal(policy.canWrite(options.type),true);
  assert.equal(policy.canWrite('class'),false);
  await assert.rejects(options.onOpenStudio('/studio'),/read-only/);
  assert.equal(policy.canExport(),false);
  await assert.rejects(options.onOpenStudio('/studio'),/read-only/);
});
