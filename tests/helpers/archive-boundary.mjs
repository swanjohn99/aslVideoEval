import {fixture,assignment,courseFor,saveCourse,submission,origin,now} from '../functional-authorization/fixture.mjs';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {computeArchiveMediaDigest} from '../../shared/classes-data/class-archive-integrity.js';
export async function archiveBoundary(t){
  const state=fixture(t);
  state.env.CLASS_ARCHIVE_SECRET='synthetic-archive-boundary-secret-123456789';
  const item=await assignment();
  const course=courseFor(item);
  await saveCourse(state.env,course);
  state.enroll('alice');state.enroll('bob');
  async function request(path,{user='alice',method='GET',body,headers={}}={}){
    const url=new URL('/api/classes-data'+path,origin);
    return handleClasses(new Request(url,{method,headers:{Origin:origin,...(body!==undefined?{'Content-Type':'application/json'}:{}),...headers},
      body:body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body)}),state.env,state.users[user],url.pathname);
  }
  const sent=await request('/student/responses/original',{method:'POST',body:submission(item)});
  if(!sent.ok)throw Error('Synthetic submission failed');
  const acquire=()=>request('/student/classes/course/archive-manifest?instructions=0');
  const envelope=await (await acquire()).json();
  const emptyMediaDigest=await computeArchiveMediaDigest([],[]);
  const finalize=(e=envelope,mediaDigest=emptyMediaDigest)=>request('/student/archives/finalize',{method:'POST',body:e.payload,headers:{'X-Archive-Signature':e.signature,'X-Archive-Media-Digest':mediaDigest}});
  const verify=(e,completion,user='alice',mediaDigest=emptyMediaDigest)=>request('/student/archives/verify',{user,method:'POST',body:e.payload,headers:{'X-Archive-Signature':e.signature,'X-Archive-Completion':completion,'X-Archive-Media-Digest':mediaDigest}});
  const remove=()=>request('/teacher/classes/course/members',{user:'teacher',method:'DELETE',body:{user_ids:['alice']}});
  return {...state,item,course,request,acquire,envelope,mediaDigest:emptyMediaDigest,finalize,verify,remove,now};
}
