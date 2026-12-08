import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {accountIdentity} from '../web/account-menu.js';

test('uses the signed-in person, not their teaching or student view', () => {
  for (const role of ['teacher','student']) {
    assert.deepEqual(accountIdentity({display_name:'Alex Morgan',email:'alex@example.com',role}),
      {initials:'AM',label:'Alex Morgan · alex@example.com'});
  }
});
test('initials handle single names, multiple words, local users and missing names', () => {
  assert.equal(accountIdentity({display_name:'  Ada  '}).initials,'AD');
  assert.equal(accountIdentity({display_name:'Ana María Cruz'}).initials,'AC');
  assert.equal(accountIdentity({email:'lee@example.com'}).initials,'LE');
  assert.deepEqual(accountIdentity({display_name:'Lee',username:'lee',role:'student'}),
    {initials:'LE',label:'Lee · lee · student'});
  assert.equal(accountIdentity(null).initials,'?');
});
test('authenticated page headers use the shared menu rather than duplicated markup', () => {
  for (const [html,js] of [['index.html','app.js'],['classes2.html','classes-data/preview.js'],['library.html','library-page.js'],['grant.html','grant.js']]) {
    const read = path => readFileSync(new URL('../web/'+path,import.meta.url),'utf8');
    assert.match(read(html), /id="account-menu-host"/);
    assert.doesNotMatch(read(html), /id="logout"|id="account-initials"/);
    assert.match(read(js), /mountAccountMenu/);
  }
});
