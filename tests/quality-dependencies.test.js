import test from 'node:test';
import assert from 'node:assert/strict';
import {compare,audit} from '../scripts/quality/dependencies.mjs';
const lock=(version)=>({packages:{'node_modules/example':{version}}});
const advisory={source:123,name:'example',range:'<2.0.0',severity:'critical'};
const report={vulnerabilities:{example:{via:[advisory]}},metadata:{}};
test('fixed advisory data detects newly vulnerable versions, reintroduction and critical escalation',()=>{assert.equal(compare(lock('2.0.0'),lock('1.0.0'),[report]).new.length,1);assert.equal(compare(lock('1.0.0'),lock('1.0.0'),[report]).existing.length,1);assert.equal(compare(lock('1.0.0'),lock('2.0.0'),[report]).resolved.length,1);assert.equal(compare(lock('1.0.0'),lock('1.0.0'),[report]).critical.length,1);});
test('advisory database changes cannot masquerade as PR introduced dependencies or offset a finding',()=>{const result=compare(lock('1.0.0'),lock('1.0.0'),[{vulnerabilities:{},metadata:{}},report]);assert.equal(result.new.length,0);const before={packages:{'node_modules/old':{name:'example',version:'1.0.0'}}};assert.equal(compare(before,lock('1.0.0'),[report]).new.length,1);});
test('audit unavailable directory is scanner error',()=>assert.throws(()=>audit('/missing-quality-directory'),/unavailable/));
