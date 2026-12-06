// Browser domain validation helpers. No storage protocol or server reconciliation.
export const PROTOCOL_VERSION = 1;
export const MAX_JSON_DEPTH = 64;
export const ERROR_STATUS = Object.freeze({
  WORKSPACE_CHANGED:409, STATE_CHANGED:409, SAVE_ID_REUSED:409,
  CHUNK_TOO_LARGE:413, INVALID_DOCUMENT:422, INVALID_SCHEDULE:422,
  PROTECTED_DELETION:422, FORBIDDEN:403, RETRYABLE:503
});
export class ContractError extends Error {
  constructor(code, message, details={}) {
    super(message); this.name='ClassesDataError'; this.code=code;
    this.status=ERROR_STATUS[code]; this.details=details;
    if (!this.status) throw new TypeError('Unknown contract error');
  }
  toJSON() {
    const error={code:this.code,message:this.message};
    for(const key of ['entity_ids','current_revision','retryable','comparison'])
      if(this.details[key]!==undefined) error[key]=this.details[key];
    return {error};
  }
}
export function fail(message,code='INVALID_DOCUMENT',details) {
  throw new ContractError(code,message,details);
}
export const own=(obj,key)=>Object.prototype.hasOwnProperty.call(obj,key);
export function object(value,name='object') {
  if(!value || typeof value!=='object' || Array.isArray(value) ||
    ![Object.prototype,null].includes(Object.getPrototypeOf(value))) fail('Invalid '+name);
  return value;
}
export function keys(value,required,optional=[],name='object') {
  object(value,name);
  for(const key of required) if(!own(value,key)) fail(name+' missing '+key);
  for(const key of Object.keys(value)) if(!required.includes(key)&&!optional.includes(key)) fail(name+' unknown '+key);
  return value;
}
export function id(value,name='id') {
  if(typeof value!=='string'||!value.length||value.length>256||!/^[A-Za-z0-9_.:-]+$/.test(value)) fail('Invalid '+name);
  return value;
}
export function integer(value,name='integer',min=0,max=Number.MAX_SAFE_INTEGER) {
  if(!Number.isSafeInteger(value)||value<min||value>max) fail('Invalid '+name);
  return value;
}
export function digest(value,name='hash') {
  if(typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value)) fail('Invalid '+name);
  return value;
}
export function bool(value,name='boolean') {
  if(typeof value!=='boolean') fail('Invalid '+name);
  return value;
}
export function string(value,name='string') {
  if(typeof value!=='string') fail('Invalid '+name);
  return value;
}
export function oneOf(value,allowed,name='value') {
  if(!allowed.includes(value)) fail('Invalid '+name);
  return value;
}
export function nullable(value,validate) {return value===null?null:validate(value);}
export function array(value,validate,name='array',max=Infinity) {
  if(!Array.isArray(value)||value.length>max) fail('Invalid '+name);
  for(let i=0;i<value.length;i++) {
    if(!own(value,i)) fail('Sparse '+name);
    validate(value[i],i);
  }
  return value;
}
export function uniqueIds(value) {
  array(value,x=>id(x)); if(new Set(value).size!==value.length) fail('Duplicate ID'); return value;
}
// JSON canonicalization: recursively sorted keys, array order intact, no lossy JS values.
export function canonicalJson(value) {
  const seen=new Set();
  function visit(v,depth) {
    if(depth>MAX_JSON_DEPTH) fail('JSON nesting exceeds limit');
    if(v===null||typeof v==='boolean'||typeof v==='string') return JSON.stringify(v);
    if(typeof v==='number') {
      if(!Number.isFinite(v)) fail('Non-finite number'); return JSON.stringify(v);
    }
    if(typeof v!=='object'||seen.has(v)) fail('Non-JSON or cyclic value');
    seen.add(v);
    let result;
    if(Array.isArray(v)) {
      array(v,()=>{}); result='['+v.map(x=>visit(x,depth+1)).join(',')+']';
    } else {
      object(v);
      result='{'+Object.keys(v).sort().map(k=>{
        if(['__proto__','constructor','prototype'].includes(k)) fail('Unsafe JSON key');
        return JSON.stringify(k)+':'+visit(v[k],depth+1);
      }).join(',')+'}';
    }
    seen.delete(v); return result;
  }
  return visit(value,0);
}
export async function sha256(bytes) {
  const hash=await globalThis.crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function hashJson(value) {return sha256(new TextEncoder().encode(canonicalJson(value)));}
