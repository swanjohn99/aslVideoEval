import test from 'node:test';
import assert from 'node:assert/strict';
import {scanHtml,compare} from '../scripts/quality/html.mjs';
import {scanCss} from '../scripts/quality/css.mjs';
for(const [name,scan,good,bad] of [
  ['HTML',scanHtml,'<p>Valid</p>','<div><span></div>'],
  ['CSS',scanCss,'p { color: red; }','p { color: #zzzzzz; }'],
]) {
  test(name+' real scanner detects defects and accepts valid source',async()=>{
    assert.equal((await scan(good)).length,0);
    assert.ok((await scan(bad)).length>0);
  });
  test(name+' individual ratchet rejects offsets and reintroductions, preserves moved findings',async()=>{
    const prior=await scan(bad);
    assert.equal(compare(bad,bad,prior,prior).length,0);
    assert.ok(compare(bad,good,prior,await scan(good)).length>0);
    const moved='\n'+bad;
    assert.equal(compare(moved,bad,await scan(moved),prior).length,0);
    const different=bad.replace(name==='HTML'?'span':'zzzzzz',name==='HTML'?'strong':'yyyyyy');
    assert.ok(compare(different,bad,await scan(different),prior).length>0);
  });
}

import {mkdtempSync,mkdirSync,writeFileSync,cpSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
for(const [name,extension,bad] of [['html','.html','<div><span></div>'],['css','.css','p { color: #zzzzzz; }']]) {
  test(name+' CLI handles renames, reintroduction and scanner errors',()=>{
    const dir=mkdtempSync(join(tmpdir(),'markup-gate-'));
    try {
      mkdirSync(join(dir,'web'));mkdirSync(join(dir,'scripts'));mkdirSync(join(dir,'config'));
      cpSync('scripts/quality',join(dir,'scripts/quality'),{recursive:true});
      cpSync('config/quality',join(dir,'config/quality'),{recursive:true});
      symlinkSync(resolve('node_modules'),join(dir,'node_modules'),process.platform === 'win32' ? 'junction' : 'dir');
      writeFileSync(join(dir,'.gitignore'),'node_modules/\n');
      const git=(...args)=>execFileSync('git',args,{cwd:dir,stdio:'pipe'});
      const file='web/old'+extension;
      git('init');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');
      writeFileSync(join(dir,file),bad);git('add','.');git('commit','-m','legacy');
      const base=git('rev-parse','HEAD').toString().trim();
      const run=()=>spawnSync(process.execPath,['scripts/quality/'+name+'.mjs',base],{cwd:dir,encoding:'utf8'});
      assert.equal(run().status,0);
      git('mv',file,'web/renamed'+extension);
      assert.equal(run().status,0,'pure rename retains individual legacy finding');
      writeFileSync(join(dir,'web/renamed'+extension),'');git('add','.');git('commit','-m','fixed');
      writeFileSync(join(dir,'web/renamed'+extension),bad);
      const restored=spawnSync(process.execPath,['scripts/quality/'+name+'.mjs','HEAD'],{cwd:dir,encoding:'utf8'});
      assert.equal(restored.status,1,restored.stderr);
      writeFileSync(join(dir,'config/quality/'+name+'.json'),'{bad');
      assert.notEqual(run().status,0,'broken scanner cannot report a clean scan');
    } finally {rmSync(dir,{recursive:true,force:true});}
  });
}

test('inline scanner suppression cannot hide new defects', async()=>{
 assert.ok((await scanHtml('<!-- html-validate-disable --><div><span></div>')).length>0);
 assert.ok((await scanCss('/* stylelint-disable */ p {color:#zzzzzz}')).length>0);
});
