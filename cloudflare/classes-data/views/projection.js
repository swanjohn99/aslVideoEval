import {canonicalJson, fail, id, integer, digest, validateRecordSource} from '../../../shared/classes-data/contracts.js';

import {publicAssessment} from '../../../shared/classes-data/instructional-content.js';

const STATES = new Set(['ready','pending','failed']);
const NODES = new Set(['doc','paragraph','text','heading','bulletList','orderedList','listItem','hardBreak','blockquote','codeBlock','horizontalRule','attachment','image','video']);
const MARKS = new Set(['bold','italic','underline','strike','code','subscript','superscript']);
const SCHEDULE = ['starts_at','ends_at'];
const own = (v,k) => Object.hasOwn(v,k);
const plain = v => v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype,null].includes(Object.getPrototypeOf(v));
const safeId = v => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,256}$/.test(v);

// Policy is a trusted, class-scoped resolution prepared by the publisher,
// never a student's payload. Unresolved IDs and all source URLs are dropped.
export function resolvePublicAsset(assetId, policy = {}) {
  if (!safeId(assetId)) return null;
  const entry = policy.assets instanceof Map ? policy.assets.get(assetId) :
    plain(policy.assets) && own(policy.assets,assetId) ? policy.assets[assetId] : undefined;
  if (!plain(entry) || entry.public !== true || !STATES.has(entry.state) || !safeId(entry.public_id)) return null;
  return {id:entry.public_id,state:entry.state};
}

export function publicDescription(node, policy = {}, depth = 0) {
  if (depth > 48 || !plain(node) || !NODES.has(node.type)) return null;
  const type = node.type;
  if (['attachment','image','video'].includes(type)) {
    const asset = resolvePublicAsset(node.attrs?.asset_id,policy);
    return asset ? {type,attrs:{asset_id:asset.id,state:asset.state,...(type==='attachment'&&typeof node.attrs?.filename==='string'&&node.attrs.filename.length<=255&&!/[\\x00-\\x1f\\x7f]/.test(node.attrs.filename)?{filename:node.attrs.filename}:{})}} : null;
  }
  if (type === 'text') {
    if (typeof node.text !== 'string') return null;
    const out = {type,text:node.text};
    if (Array.isArray(node.marks)) {
      const marks = [...new Set(node.marks.filter(m=>plain(m)&&MARKS.has(m.type)).map(m=>m.type))];
      if (marks.length) out.marks = marks.map(type=>({type}));
    }
    return out;
  }
  const out = {type};
  if (type === 'heading' && Number.isInteger(node.attrs?.level) && node.attrs.level>=1 && node.attrs.level<=6)
    out.attrs = {level:node.attrs.level};
  if (type === 'orderedList' && Number.isSafeInteger(node.attrs?.start) && node.attrs.start>0)
    out.attrs = {start:node.attrs.start};
  if (!['hardBreak','horizontalRule'].includes(type) && Array.isArray(node.content))
    out.content = node.content.map(child=>publicDescription(child,policy,depth+1)).filter(Boolean);
  return out;
}

function publicHeader(v) {
  id(v.id);
  if (typeof v.title !== 'string') fail('Invalid public title');
  const out = {id:v.id,title:v.title,publication_state:'published'};
  for (const k of SCHEDULE) out[k] = v[k] == null ? null : integer(v[k],k);
  return out;
}
const RESPONSE_TYPES = new Set(['video','written','both','video_only','written_only','video_and_written','submission','quiz','video_response','written_response']);
function publicItem(v,policy) {
  if (!['lesson','assignment'].includes(v.type)) fail('Invalid item type');
  const out = {...publicHeader(v),type:v.type,description:publicDescription(v.description,policy)};
  const asset = resolvePublicAsset(v.asset_id,policy);
  out.asset_id = asset?.id ?? null;
  if (asset) out.asset_state = asset.state;
  if (v.type === 'assignment') {
    out.version = integer(v.version,'version',1);
    out.definition_revision = digest(v.definition_revision);
    out.due_at = v.due_at == null ? null : integer(v.due_at,'due_at');
    out.grace_days = integer(v.grace_days,'grace_days');
    out.closes_at = v.closes_at == null ? null : integer(v.closes_at,'closes_at');
    if (['scheduled','manual_close','manual','due','inherited'].includes(v.close_origin)) out.close_origin=v.close_origin;
    if(own(v,'assessment'))out.assessment=publicAssessment(v.assessment);
    for (const k of ['response_type','response_mode','assignment_type']) if(RESPONSE_TYPES.has(v[k])) out[k]=v[k];
    for (const k of ['allow_video_response','allow_written_response','continuous_recording','continuous_recording_only','timed_assignment'])
      if(typeof v[k]==='boolean') out[k]=v[k];
    for (const k of ['time_limit_seconds','max_attempts','attempts']) if(Number.isSafeInteger(v[k])&&v[k]>=0) out[k]=v[k];
  }
  return out;
}

// A preorder stream, not a whole-class tree. Visibility is independent of time
// and of the student's roster. Do not include teacher revision: private edits
// must not change otherwise identical public bytes.
export async function* buildClassView(records,policy = {}) {
  validateRecordSource(records);
  let course,unit,courseVisible=false,unitVisible=false;
  for await (const record of records) {
    const v=record.value;
    if (!plain(v)) fail('Invalid class record');
    id(v.id);
    if (record.kind==='class') {
      if(course || record.parent_id!==null) fail('Invalid class root');
      course=v.id; courseVisible=v.publication_state==='published';
      if(courseVisible) {
        const header=publicHeader(v);
        if(typeof v.timezone==='string') header.timezone=v.timezone;
        if(typeof v.deadline_time==='string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.deadline_time)) header.deadline_time=v.deadline_time;
        yield {kind:'class',parent_id:null,value:header};
      }
    } else if(record.kind==='unit') {
      if(!course || record.parent_id!==course) fail('Invalid unit parent');
      unit=v.id;unitVisible=courseVisible&&v.publication_state==='published';
      if(unitVisible) yield {kind:'unit',parent_id:course,value:publicHeader(v)};
    } else if(record.kind==='item') {
      if(!unit || record.parent_id!==unit) fail('Invalid item parent');
      if(unitVisible&&v.publication_state==='published') yield {kind:'item',parent_id:unit,value:publicItem(v,policy)};
    } else fail('Invalid record kind');
  }
  if(!course) fail('Missing class root');
}

// Canonical record array without buffering the entire class. A single large
// description can still be a large record; the shared byte codec splits it.
export async function* publicViewBytes(records,policy) {
  const encoder=new TextEncoder();
  yield encoder.encode('[');
  let first=true;
  for await(const record of buildClassView(records,policy)) {
    yield encoder.encode((first?'':',')+canonicalJson(record));first=false;
  }
  yield encoder.encode(']');
}

export function participationWindow(course,unit,item) {
  return {starts_at:Math.max(course.starts_at??0,unit.starts_at??0,item.starts_at??0),closes_at:item.closes_at??null};
}
export function participationStatus({course,unit,item,membership,eligible,now}) {
  const window=participationWindow(course,unit,item);
  return { ...window,eligible:membership===true&&eligible===true&&item.type==='assignment'&&
    [course,unit,item].every(x=>x.publication_state==='published')&&now>=window.starts_at&&
    (window.closes_at===null||now<window.closes_at) };
}
