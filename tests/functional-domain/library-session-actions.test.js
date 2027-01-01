import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';

test('Library startup waits for a real lock and embedded Authoring rejects ownership loss without releasing the parent lock',async t=>{
  let retry,options,policy,active=false,released=0;
  const host={querySelector:()=>host,prepend(){},append(){},remove(){},classList:{toggle(){}}};
  Object.assign(globalThis,{
    window:{addEventListener(){}},location:{search:'?type=lesson'},
    document:{getElementById:()=>host,createElement:()=>host,querySelector:()=>null},localStorage:{setItem(){}},
    fixture:{
      session:{acquire:async()=>false,release:()=>{released++;},snapshot:()=>({state:'unsupported',active})},
      notice:config=>({start(){retry=config.onReady;}}),
      catalog:config=>{policy=config;return {workspace:()=>({isReadOnly:()=>!active})};},
      mount:(_,config)=>{options=config;},
      loadTarget:async()=>{active=false;return {source:{accountId:'teacher',workspace:'lesson',documentId:'e1',nodeId:'e1'},node:{id:'e1'},breadcrumb:'Entry'};}
    }
  });
  const doubles={
    'background-activity-ui.js':'export function mountBackgroundActivity(){}',
    'library-background-sync.js':'export async function syncLibraryClasses(){} export async function recoverLibraryInstructions(){}',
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
    'studio-tab.js':'export const bindStudioLink=null,openStudioTab=null;',
    'studio-authoring.js':'export const mountAuthoring=async()=>null;',
    'studio-authoring-media.js':'export const createAuthoringMediaClient=()=>({dispose(){}});',
    'library-authoring-source.js':'export const loadLibraryAuthoringTarget=fixture.loadTarget,saveLibraryAuthoringPatch=async()=>null;'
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
  await assert.rejects(options.onOpenStudio({entry:{id:'e1'},node:{id:'e1'}}),/Embedded authoring view is unavailable|read-only/);
  assert.equal(policy.canExport(),false);
  assert.equal(released,0);
  await assert.rejects(options.onOpenStudio({entry:{id:'e1'},node:{id:'e1'}}),/Embedded authoring view is unavailable|read-only/);
  assert.equal(released,0);
});
