import test from 'node:test';
import assert from 'node:assert/strict';
import {exportLibraryEntries,prepareLibraryImport,filterLibraryEntries,libraryDescriptionWithoutImages}
  from '../web/shared-library-operations.js';
import {exportTeachingLibraryFolder,previewTeachingLibraryFolder} from '../web/teaching-library-transfer.js';

const formatted=[{type:'p',children:[{type:'strong',children:[{type:'text',text:'Bold'}]},
  {type:'em',children:[{type:'text',text:'Italic'}]},
  {type:'u',children:[{type:'text',text:'Underlined'}]},{type:'br'},
  {type:'img',src:'data:image/jpeg;base64,AA=='}]},
  {type:'ul',children:[{type:'li',children:[{type:'text',text:'Bullet'}]}]},
  {type:'ol',children:[{type:'li',children:[{type:'text',text:'Numbered'}]}]}];
const clean=structuredClone(formatted);clean[0].children.pop();
const entry=(type,extra={})=>({id:'entry',title:'Greetings',library_type:type,tags:['ASL'],
  favorite:true,description:formatted,asset_id:'video',...extra});

for(const libraryType of ['unit','assignment']){
  test(libraryType+' export/import preserves formatting and favorites and excludes embedded images',()=>{
    const source=entry(libraryType);
    const json=exportLibraryEntries([source],{libraryType});
    const parsed=JSON.parse(json);
    assert.deepEqual(parsed.entries[0].description,clean);
    assert.doesNotMatch(json,/base64|"img"|\[object Object\]/);
    assert.deepEqual(source.description,formatted,'export must not mutate saved content');
    const preview=prepareLibraryImport(json,[],{libraryType,resolveAsset:id=>id==='video'});
    assert.deepEqual(preview.records[0].description,clean);
    assert.equal(preview.records[0].favorite,true);
    assert.equal(preview.records[0].asset_id,'video');
    assert.equal(preview.records[0].importAction,'create');
    assert.equal(prepareLibraryImport(json,[source],{libraryType}).records.length,0);
  });
}

test('assignment library v2 carries reusable settings and quiz definitions while accepting v1 defaults',()=>{
  const assignment={extra_time_seconds:null,max_attempts:4,continuous_recording_only:true,
    text_response_required:true,video_response_required:true,target:'Use complete sentences',
    questions:[{id:'q1',at_seconds:4,question_type:'multiple_choice',prompt:'Choose one',options:['A','B'],correct_option:1}]};
  const exported=JSON.parse(exportLibraryEntries([entry('assignment',{assignment})],{libraryType:'assignment'}));
  assert.equal(exported.version,2);assert.deepEqual(exported.entries[0].assignment,assignment);
  assert.deepEqual(prepareLibraryImport(exported,[],{libraryType:'assignment'}).records[0].assignment,assignment);
  exported.version=1;delete exported.entries[0].assignment;
  assert.deepEqual(prepareLibraryImport(exported,[],{libraryType:'assignment'}).records[0].assignment,{});
});

test('imports reject mismatched types, malformed formatting and unsafe media paths',()=>{
  const json=JSON.parse(exportLibraryEntries([entry('unit')]));
  assert.throws(()=>prepareLibraryImport(json,[],{libraryType:'assignment'}),/Unsupported/);
  json.entries[0].description=[{type:'script',children:[]}];
  assert.throws(()=>prepareLibraryImport(json,[]),/Unsupported description/);
  json.entries[0].description=[];
  json.entries[0].media_file='media/../secret.webm';
  const preview=prepareLibraryImport(json,[],{resolveMedia:()=>true});
  assert.equal(preview.records.length,0);
  assert.equal(preview.warnings.length,1);
});

test('empty/image-only entries and invalid titles/tags are skipped after image extraction',()=>{
  const values=[entry('unit',{title:'Images',asset_id:null,description:[{type:'img',src:'data:image/jpeg;base64,AA=='}]}),
    entry('unit',{title:'x'.repeat(201)}),entry('unit',{title:'Tags',tags:['x'.repeat(61)]})];
  const preview=prepareLibraryImport(exportLibraryEntries(values),[]);
  assert.equal(preview.records.length,0);
  assert.equal(preview.skipped.length,3);
  assert.throws(()=>libraryDescriptionWithoutImages([{type:'p',children:'bad'}]),/Unsupported/);
});

test('favorites combine with search across structured description text',()=>{
  const all=[entry('unit'),entry('unit',{id:'other',favorite:false})];
  assert.deepEqual(filterLibraryEntries(all,{query:'numbered',favoritesOnly:true}).map(x=>x.id),['entry']);
  assert.equal(filterLibraryEntries(all,{query:'missing',favoritesOnly:true}).length,0);
});

function directoryFixture({failMedia=false}={}){
  const files=new Map();
  const directory=prefix=>({
    getDirectoryHandle:async name=>directory(prefix+name+'/'),
    getFileHandle:async name=>({createWritable:async()=>({
      write:async value=>{if(failMedia&&prefix.includes('/media/'))throw new Error('Disk full');files.set(prefix+name,value);},
      close:async()=>{},abort:async()=>{}
    })})
  });
  return {files,root:directory('')};
}

test('portable folder deduplicates videos and imports them in another account',async()=>{
  const {files,root}=directoryFixture();
  let downloads=0;
  const result=await exportTeachingLibraryFolder([entry('unit'),entry('unit',{id:'second',title:'Again'})],{
    libraryType:'unit',directory:root,videoBlob:async()=>{downloads++;return new Blob(['video'],{type:'video/mp4'});}
  });
  assert.deepEqual(result,{entries:2,videos:1});assert.equal(downloads,1);
  const selected=[...files].map(([path,data])=>{
    const file=new File([data],path.split('/').at(-1));
    Object.defineProperty(file,'webkitRelativePath',{value:path});return file;
  });
  const preview=await previewTeachingLibraryFolder(selected,[],{libraryType:'unit'});
  assert.equal(preview.records.length,2);assert.equal(preview.warnings.length,0);
  assert.equal(preview.records[0].asset_id,null,'foreign asset IDs must not be trusted');
  assert.equal(preview.media.get(preview.records[0].media_file).size,5);
  assert.deepEqual(preview.records[0].description,clean);
});

test('failed video export does not publish a catalog claiming success',async()=>{
  const {files,root}=directoryFixture({failMedia:true});
  await assert.rejects(exportTeachingLibraryFolder([entry('unit')],{
    libraryType:'unit',directory:root,videoBlob:async()=>new Blob(['video'])
  }),/Disk full/);
  assert.equal([...files.keys()].some(name=>name.endsWith('library.json')),false);
});

test('pending local videos export from local storage and retain usable media paths',async()=>{
  const {files,root}=directoryFixture();
  const sources=[];
  await exportTeachingLibraryFolder([entry('assignment',{asset_id:null,job_id:'job',local_id:'local:video'})],{
    libraryType:'assignment',directory:root,videoBlob:async id=>{sources.push(id);return new Blob(['video']);}
  });
  assert.deepEqual(sources,['local:video']);
  assert.equal([...files.keys()].filter(name=>name.includes('/media/')).length,1);
});


test('library ranks exact titles, partial titles and description-only matches; tags are separate filters',()=>{
  const text=value=>[{type:'text',text:value}];
  const entries=[
    {id:'description',title:'Review',description:text('The alphabet'),tags:['ASL'],favorite:true},
    {id:'partial',title:'Meet the alphabet',description:text('alphabet'),tags:['ASL'],favorite:true},
    {id:'tag',title:'Tag only',tags:['alphabet'],favorite:true},
    {id:'exact',title:'Alphabet',description:text('alphabet'),tags:['ASL'],favorite:true},
    {id:'unstarred',title:'Alphabet review',tags:['ASL'],favorite:false}
  ];
  assert.deepEqual(filterLibraryEntries(entries,{query:' ALPHABET '}).map(e=>e.id),['exact','partial','unstarred','description']);
  assert.deepEqual(filterLibraryEntries(entries,{query:'alphabet',tags:['asl','practice'],favoritesOnly:true}).map(e=>e.id),['exact','partial','description']);
  assert.deepEqual(filterLibraryEntries(entries,{tags:['alphabet']}).map(e=>e.id),['tag']);
});
