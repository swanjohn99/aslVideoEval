import test from 'node:test';
import assert from 'node:assert/strict';
import {filterLibraryEntries} from '../../web/shared-library-operations.js';

test('Library text search matches partial tags alongside titles and filters',()=>{
  const tagged={title:'One',tags:['Greetings','Beginner'],favorite:true};
  const title={title:'Greet',tags:['Beginner'],favorite:true};
  const other={title:'Two',tags:['Greetings'],favorite:true};
  const entries=[tagged,other,{...tagged,favorite:false},title];
  const results=filterLibraryEntries(entries,{query:' GREET ',searchTags:true,tags:['beginner'],favoritesOnly:true});
  assert.deepEqual(results,[title,tagged],'RED-GREEN: library text search must include matching tags after exact titles');
});
