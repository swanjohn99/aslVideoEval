import {fail,id,integer,MAX_PAGE_REFERENCES,validateRootDescriptor,hashJson} from '../../../shared/classes-data/contracts.js';
import {buildClassView} from './projection.js';

const lower=v=>String(v??'').normalize('NFKC').toLowerCase();
const validNames=v=>Array.isArray(v)?v.filter(x=>typeof x==='string'):[];
const year=(v)=>{
  const date=v.ends_at??v.starts_at;
  if(date==null)return 'undated';
  try{return new Intl.DateTimeFormat('en',{year:'numeric',timeZone:v.timezone??'UTC'}).format(date);}
  catch{return String(new Date(date).getUTCFullYear());}
};

// Flat title index: one row per class/unit/item, so a huge individual class
// cannot create an unbounded catalog entry. Stable identity, not title, is key.
export async function* buildCatalogRecords(records,{teacher_id,descriptor,owner=false,tagNames={}}) {
  id(teacher_id);validateRootDescriptor(descriptor);
  if(owner ? descriptor.kind!=='archived-class' : descriptor.kind!=='class-view')fail('Invalid catalog descriptor kind');
  const source=owner?records:buildClassView(records);
  let course,unit,order=0;
  for await(const record of source) {
    const v=record.value;id(v.id);
    if(typeof v.title!=='string')fail('Invalid catalog title');
    if(record.kind==='class'){
      if(course||record.parent_id!==null)fail('Invalid catalog class root');
      course=v;unit=null;
    }else if(record.kind==='unit'){
      if(!course||record.parent_id!==course.id)fail('Invalid catalog unit parent');
      unit=v;
    }else if(record.kind==='item'){
      if(!unit||record.parent_id!==unit.id)fail('Invalid catalog item parent');
    }else fail('Invalid catalog record');
    const row={id:v.id,title:v.title,kind:record.kind==='item'?v.type:record.kind,
      class_id:course.id,parent_id:record.parent_id,teacher_id,year:year(course),
      class_title:course.title,class_starts_at:course.starts_at??null,class_ends_at:course.ends_at??null,
      starts_at:v.starts_at??null,ends_at:v.ends_at??null,publication_state:v.publication_state,
      order:order++,descriptor_doc_id:descriptor.doc_id};
    if(record.kind==='class')row.descriptor=descriptor;
    if(owner){
      row.tags=validNames(course.tags);
      row.tag_names=row.tags.map(k=>Object.hasOwn(tagNames,k)&&typeof tagNames[k]==='string'?tagNames[k]:k);
      row.favorite=course.favorite===true;
      if(record.kind==='item'&&v.type==='assignment'){
        row.group_id=v.group_id;row.version=v.version;row.predecessor_id=v.predecessor_id??null;
        row.due_at=v.due_at??null;row.closes_at=v.closes_at??null;
      }
    }
    yield row;
  }
}
export async function* catalogPages(records,pageSize=MAX_PAGE_REFERENCES) {
  integer(pageSize,'page size',1,MAX_PAGE_REFERENCES);
  let page=[];
  for await(const row of records){page.push(row);if(page.length===pageSize){yield page;page=[];}}
  if(page.length)yield page;
}

// Same predicate for loaded rows and indexed candidates. Group matches by
// stable class ID in the existing full-row renderer; do not dedupe by title.
export function matchesCatalogRow(row,{query='',tagIds=[],favoritesOnly=false,preferences}={}) {
  const privateRow=preferences?.get?.(row.class_id);
  const tags=privateRow?.tags??row.tags??[];
  const names=privateRow?.tag_names??row.tag_names??[];
  const favorite=privateRow?.favorite??row.favorite??false;
  if(favoritesOnly&&!favorite)return false;
  if(tagIds.length&&!tagIds.some(t=>tags.includes(t)))return false;
  const needle=lower(query).trim();
  return !needle||[row.title,row.class_title,...names].some(v=>lower(v).includes(needle));
}
export async function* searchCatalog(records,options) {
  for await(const row of records)if(matchesCatalogRow(row,options))yield row;
}

// Optional immutable per-page hash, for a catalog publisher's manifest.
// The authoritative generation and access revision remain storage's job.
export async function catalogPageReference(records,ordinal) {
  integer(ordinal);if(!Array.isArray(records)||records.length>MAX_PAGE_REFERENCES)fail('Invalid catalog page');
  return {ordinal,raw_sha256:await hashJson(records),count:records.length};
}
