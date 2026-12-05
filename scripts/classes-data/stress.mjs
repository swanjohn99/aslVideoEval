import {gzipSync} from 'node:zlib';
import {encodeDocument,splitDescriptor,joinDescriptor,decodeDocument,readUtf8,pageReferences} from '../../shared/classes-data/codec.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
import {entropy,hash,generate} from './generate.mjs';

const bytes=value=>Buffer.from(canonicalJson(value));
export async function* stressCases(seed){
  const prefix='{"text":"';
  const text='a'.repeat(999999-Buffer.byteLength(prefix))+'🤟'+'z'.repeat(1000000);
  const {value:fixture}=await generate({seed}).next();
  const course=structuredClone(fixture.workspace.classes[0]);
  // First lesson can grow without changing any assignment definition hash.
  course.units[0].items[1].description={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:entropy(seed+':class',2400000)}]}]};
  const valid=[
    ['large-class','working-class',bytes(course)],
    ['utf8-boundary','working-class',Buffer.from(prefix+text+'"}')],
    ['repetitive','working-class',bytes({description:'repeat '.repeat(350000)})],
    ['entropy','working-class',bytes({description:entropy(seed,2600000)})],
    ['growing-archive','archived-class',bytes({classes:Array.from({length:300},(_,i)=>({id:'archive-'+i,title:'Archive '+i,description:'a'.repeat(5000)}))})],
    ['oversized-catalog','catalog',bytes({pages:pageReferences(Array.from({length:12000},(_,i)=>({id:'class-'+i,title:'Synthetic '+i+' '+entropy(seed+':'+i,100)})))})]
  ];
  for(const [name,kind,raw] of valid){
    const encoded=await encodeDocument(raw,{teacher_id:'synthetic-'+seed,doc_id:name,kind});
    const chunks=[];for await(const c of encoded.chunks)chunks.push(c.gzip);
    const pages=await splitDescriptor(encoded.descriptor,'synthetic-generation');
    const joined=await joinDescriptor(pages.root,ref=>pages.pages[ref.ordinal].page);
    if(await readUtf8(decodeDocument(joined,c=>chunks[c.ordinal]))!==raw.toString('utf8'))throw new Error('Stress round trip failed: '+name);
    yield {name,valid:true,descriptor:encoded.descriptor,pages,files:chunks.map((b,i)=>({name:i+'.gz',bytes:b}))};
    if(name==='utf8-boundary'){
      const corrupt=Buffer.from(chunks[0]);corrupt[0]^=255;
      yield {name:'corrupt-gzip',valid:false,descriptor:encoded.descriptor,files:[{name:'0.gz',bytes:corrupt}]};
      yield {name:'truncated-gzip',valid:false,descriptor:encoded.descriptor,files:[{name:'0.gz',bytes:chunks[0].subarray(0,-8)}]};
      const wrong=structuredClone(encoded.descriptor);wrong.chunks[0].raw_sha256='0'.repeat(64);
      yield {name:'wrong-hash',valid:false,descriptor:wrong,files:[{name:'0.gz',bytes:chunks[0]}]};
    }
  }
  const raw=Buffer.from(entropy(seed+':oversize',2600000));
  const gzip=gzipSync(raw);
  if(gzip.length<1800000)throw new Error('Oversize recipe did not exceed transport bound');
  yield {name:'oversized-transport',valid:false,raw_bytes:raw.length,raw_sha256:hash(raw),gzip_bytes:gzip.length,files:[{name:'0.gz',bytes:gzip}]};
  const duplicate=structuredClone(fixture.workspace.classes[0]);duplicate.units[0].items[1].id=duplicate.units[0].items[0].id;
  yield {name:'duplicate-ids',valid:false,files:[{name:'data.json',bytes:bytes(duplicate)}]};
  yield {name:'depth-overflow',valid:false,files:[{name:'data.json',bytes:Buffer.from('['.repeat(80)+'0'+']'.repeat(80))}]};
}
