import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scan,compare} from '../scripts/quality/types.mjs';
const settings={entries:['shared/domain.js'],roots:['shared','web'],compilerOptions:{allowJs:true,checkJs:true,noEmit:true,skipLibCheck:true,target:'ES2022',module:'ESNext',moduleResolution:'Bundler'}};
function fixture(domain,caller) {
 const root=mkdtempSync(join(tmpdir(),'contract-test-'));mkdirSync(join(root,'shared'));mkdirSync(join(root,'web'));
 writeFileSync(join(root,'shared/domain.js'),domain);writeFileSync(join(root,'web/caller.js'),caller);
 try{return scan(root,settings);}finally{rmSync(root,{recursive:true,force:true});}
}
const domain='/** @param {number} value @returns {number} */\nexport function twice(value) { return value * 2; }';
test('actual checkJs accepts public contract and checks unchanged callers',()=>{
 assert.equal(fixture(domain,"import {twice} from '../shared/domain.js'; twice(2);").findings.length,0);
 const findings=fixture(domain,"import {twice} from '../shared/domain.js'; twice('bad');").findings;
 assert.ok(findings.some(f=>f.file==='web/caller.js'&&f.code===2345));
 const changed=fixture(domain.replace('{number} value','{string} value'),"import {twice} from '../shared/domain.js'; twice(2);");
 assert.ok(changed.findings.some(f=>f.file==='web/caller.js'&&f.code===2345));
});
test('actual checkJs detects incompatible return',()=>{
 assert.ok(fixture(domain.replace('return value * 2',"return 'wrong'"),'').findings.some(f=>f.code===2322));
});
test('ratchet cannot offset a new error, retains moves and multiplicity, detects reintroduction',()=>{
 const bad=fixture(domain,"import {twice} from '../shared/domain.js'; twice('bad');").findings;
 assert.equal(compare(bad,bad).added.length,0);
 assert.equal(compare([],bad).added.length,bad.length);
 assert.equal(compare(bad,[...bad,...bad]).added.length,bad.length);
 assert.equal(compare(bad,bad.map(f=>({...f,line:100}))).added.length,0);
 assert.equal(compare(bad,bad.map(f=>({...f,anchor:'different'}))).added.length,bad.length);
 assert.equal(compare(bad,bad.map(f=>({...f,file:'web/renamed.js'})),new Map([['web/caller.js','web/renamed.js']])).added.length,0);
});
test('invalid compiler configuration fails scanner instead of returning clean',()=>{
 assert.throws(()=>scan(process.cwd(),{...settings,compilerOptions:{target:'invalid'}}));
});
test('real compiler findings cannot trade one bad call for a different bad call',()=>{
 const before=fixture(domain,"import {twice} from '../shared/domain.js'; twice('old');").findings;
 const after=fixture(domain,"import {twice} from '../shared/domain.js'; twice('new');").findings;
 assert.equal(before.length,after.length);
 assert.ok(compare(before,after).added.length>0);
 const clean=fixture(domain,"import {twice} from '../shared/domain.js'; twice(2);").findings;
 assert.equal(compare(before,clean).added.length,0);
 assert.ok(compare(clean,before).added.length>0);
});
