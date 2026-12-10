import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=path=>readFileSync(new URL('../web/'+path,import.meta.url),'utf8');
const palette=source('ui-palette.css');
const tokens=Object.fromEntries([...palette.matchAll(/--ui-([\w-]+):\s*([^;]+);/g)].map(m=>[m[1],m[2]]));
function luminance(hex){
  const rgb=hex.slice(1).match(/../g).map(v=>parseInt(v,16)/255)
    .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
}
test('Studio and Classes share one fixed light palette',()=>{
  for(const path of ['style.css','cloud-portal.css']){
    const css=source(path);
    assert.match(css,/@import url\('\.\/ui-palette\.css'\)/);
    assert.match(css,/color-scheme:\s*light/);
    for(const key of ['bg','panel','soft','line','text','muted','mint','mint-ink','warm','danger'])
      assert.match(css,new RegExp('--'+key+':\\s*var\\(--ui-'+key+'(?:,|\\))'));
  }
  for(const path of ['style.css','cloud-portal.css','unit-lesson-view.css','quiz-student.css','studio-connectivity.css'])
    for(const match of source(path).matchAll(/var\(--ui-([\w-]+)/g))
      assert.ok(tokens[match[1]],path+': undefined '+match[1]);
});
test('application and media text colors have sufficient contrast',()=>{
  for(const [fg,bg] of [['text','bg'],['text','panel'],['muted','bg'],['mint-ink','mint'],['mint-ink','primary-hover'],['warning-text','warning-surface'],['success-text','panel'],['media-text','media-surface'],['media-muted','media-overlay'],['media-accent','media-placeholder'],['media-timestamp','media-surface']]){
    const [a,b]=[luminance(tokens[fg]),luminance(tokens[bg])].sort((a,b)=>b-a);
    assert.ok((a+.05)/(b+.05)>=4.5,fg+'/'+bg);
  }
});
test('media surfaces and warm and cool discussion accents remain distinct',()=>{
  assert.match(source('style.css'),/\.video-shell\{[^}]*background:var\(--ui-media-surface\)/);
  assert.match(source('unit-lesson-view.css'),/--instruction-accent:var\(--ui-instruction-accent\)/);
  assert.match(source('unit-lesson-view.css'),/--discussion-accent:var\(--ui-discussion-accent\)/);
  assert.notEqual(tokens['instruction-accent'],tokens['discussion-accent']);
});
