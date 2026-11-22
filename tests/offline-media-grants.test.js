import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {issueOfflineMediaGrant} from '../cloudflare/offline-media-grants.js';
import {createOfflineMediaGrantStore} from '../web/offline-media-grants.js';

function database() {
  let row=null;
  return {
    prepare(sql) {
      let values=[];
      return {
        bind(...args) {values=args;return this;},
        async first() {
          assert.match(sql,/SELECT private_jwk,public_jwk/);
          return row;
        },
        async run() {
          assert.match(sql,/INSERT OR IGNORE INTO offline_media_signing_keys/);
          row ||= {private_jwk:values[0],public_jwk:values[1]};
          return {meta:{changes:1}};
        },
      };
    },
  };
}
function browserStorage() {
  const state=new Map();
  return {
    getItem:key=>state.get(key) ?? null,
    setItem:(key,value)=>state.set(key,String(value)),
    removeItem:key=>state.delete(key),
  };
}
const issuedAt=Date.UTC(2026,10,22,12,0,0);
const info={accountId:'student-1',assetId:'clip-1',version:'v1'};

test('server signs grants and offline browser independently verifies the persisted signature',async()=>{
  const db=database(),storage=browserStorage();
  const first=await issueOfflineMediaGrant(db,info,{subtle:webcrypto.subtle,now:()=>issuedAt});
  const second=await issueOfflineMediaGrant(db,info,{subtle:webcrypto.subtle,now:()=>issuedAt+1000});
  assert.deepEqual(second.publicKey,first.publicKey);
  assert.equal(first.expiresAt-first.issuedAt,86400000);
  const client=createOfflineMediaGrantStore({storage,subtle:webcrypto.subtle,origin:'https://school.test'});
  await client.saveGrant({...info,grant:first});
  assert.deepEqual(await client.loadGrant(info),first);
  assert.equal(await client.verifyOfflineGrant(first,{assetId:'clip-1',version:'v1'}),true);
  assert.equal(await client.verifyOfflineGrant(first,{assetId:'clip-1',version:'other'}),false);
  assert.equal(await client.verifyOfflineGrant({...first,expiresAt:first.expiresAt+1000},
    {assetId:'clip-1',version:'v1'}),false);
  assert.equal(await client.verifyOfflineGrant({...first,signature:'AAAAAA'},
    {assetId:'clip-1',version:'v1'}),false);
});

test('offline grant fails closed without an online-pinned public key',async()=>{
  const grant=await issueOfflineMediaGrant(database(),info,{subtle:webcrypto.subtle,now:()=>issuedAt});
  const fresh=createOfflineMediaGrantStore({storage:browserStorage(),subtle:webcrypto.subtle,origin:'https://school.test'});
  assert.equal(await fresh.verifyOfflineGrant(grant,{assetId:'clip-1',version:'v1'}),false);
});

test('offline grant cannot be replayed across accounts or immutable video versions',async()=>{
  const grant=await issueOfflineMediaGrant(database(),info,{subtle:webcrypto.subtle,now:()=>issuedAt});
  const storage=browserStorage();
  const student=createOfflineMediaGrantStore({storage,subtle:webcrypto.subtle,origin:'https://school.test'});
  await student.saveGrant({...info,grant});
  assert.equal(await student.loadGrant({...info,accountId:'student-2'}),null);
  assert.equal(await student.loadGrant({...info,version:'v2'}),null);
  assert.equal(await student.verifyOfflineGrant({...grant,accountId:'student-2'},
    {assetId:'clip-1',version:'v1'}),false);
  // A different origin never inherits trust or grants.
  const another=createOfflineMediaGrantStore({storage,subtle:webcrypto.subtle,origin:'https://another.test'});
  assert.equal(await another.verifyOfflineGrant(grant,{assetId:'clip-1',version:'v1'}),false);
});
