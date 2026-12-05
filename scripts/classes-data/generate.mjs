import {createHash} from 'node:crypto';
import {canonicalJson,validateActivityRecord} from '../../shared/classes-data/contracts.js';
import {fixtureId,definitionRevision,classRecords,validateClass,canParticipate,isPublished} from '../../shared/classes-data/model.js';
import {scheduleTimestamp,shiftCalendarDays} from '../../web/schedule-dates.js';

export const VERSION='classes-data-fixtures-v2.0.0';
export const CLOCK=Date.parse('2026-11-15T17:00:00Z');
export const NORMAL=Object.freeze({teachers:50,students:60,classes:63,units:8,items:10,events:900});
export const SMOKE=Object.freeze({teachers:2,students:6,classes:8,units:2,items:6,events:12});
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
export const json=value=>canonicalJson(value);
const zones=['America/New_York','America/Chicago','America/Los_Angeles','Asia/Kolkata','Europe/London'];
const day=(date,n)=>new Date(Date.parse(date+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
const id=(seed,...p)=>fixtureId('synthetic-'+seed,...p);
const state=published=>published?'published':'draft';
export function entropy(seed,size){
  const pieces=[];let length=0;
  for(let i=0;length<size;i++){const p=createHash('sha256').update(seed+':'+i).digest('base64url');pieces.push(p);length+=p.length;}
  return pieces.join('').slice(0,size);
}
export async function* generate({seed='20261204',profile=SMOKE}={}){
  if(!/^[a-zA-Z0-9_-]{1,40}$/.test(seed))throw new Error('Invalid synthetic seed');
  for(const k of Object.keys(NORMAL))if(!Number.isSafeInteger(profile[k])||profile[k]<1||profile[k]>NORMAL[k])throw new Error('Invalid fixture profile: '+k);
  if(profile.classes<8||profile.units<2||profile.items<6)throw new Error('Profile must cover named scenarios');
  for(let t=0;t<profile.teachers;t++){
    const teacher_id=id(seed,'teacher',t),students=Array.from({length:profile.students},(_,s)=>id(seed,'student',t,s));
    const classes=[],memberships=[],events=[],scenarios={};
    const timezone=zones[t%zones.length],deadline_time='16:00';
    const ts=(d,end=false)=>scheduleTimestamp(d,timezone,end,deadline_time);
    const dates=new Map();
    const at=(d,end=false)=>{const k=d+':'+end;if(!dates.has(k))dates.set(k,ts(d,end));return dates.get(k);};
    for(let c=0;c<profile.classes;c++){
      // First eight are reserved for deterministic acceptance/visibility tests.
      const phase=c===0?'race':c===1?'future':c===2?'draft':c===3?'after-end':c===4?'manual':c===5?'grace':c===6?'draft-unit':c===7?'archive':c%3===0?'archive':c%3===1?'active':'future';
      const past=['archive','after-end'].includes(phase);
      const start=phase==='future'?'2026-12-01':past?'2026-07-01':'2026-10-01';
      const end=phase==='future'?'2027-02-28':past?'2026-09-30':'2026-12-31';
      const class_id=id(seed,'class',t,c);
      const course={id:class_id,title:'Synthetic ASL '+phase+' '+t+'-'+c,revision:1,publication_state:state(phase!=='draft'),timezone,deadline_time,starts_at:at(start),ends_at:at(end,true),tags:[phase],favorite:c%5===0,units:[]};
      for(const student_id of students)memberships.push({teacher_id,class_id,student_id,active:true,revision:1});
      for(let u=0;u<profile.units;u++){
        const unit={id:id(seed,'unit',t,c,u),title:'Unit '+(u+1),publication_state:state(!(phase==='draft-unit'&&u===0)),starts_at:at(start),ends_at:at(end,true),items:[]};
        for(let i=0;i<profile.items;i++){
          const item_id=id(seed,'item',t,c,u,i);
          const assignment=i%2===0;
          const item={id:item_id,type:assignment?'assignment':'lesson',title:(assignment?'Assignment ':'Lesson ')+(i+1),publication_state:'published',starts_at:at(start),ends_at:null,asset_id:null,description:{type:'doc',content:[{type:'blockquote',content:[{type:'paragraph',content:[{type:'text',text:'Practice signing '+c+'/'+u+'/'+i+' – café 🤟',marks:[{type:'bold'}]}]}]},{type:'bulletList',content:[{type:'listItem',content:[{type:'paragraph',content:[{type:'text',text:'Synthetic instructional content.'}]}]}]}],private_attachment_id:id(seed,'private',t,c,u,i)}};
          if(assignment){
            let due=at(past?'2026-09-25':phase==='future'?'2027-01-15':'2026-12-01',true),grace=0,close_origin='schedule';
            if(phase==='after-end'){item.starts_at=at('2026-11-01');due=at('2026-11-30',true);}
            if(phase==='grace'){due=at('2026-11-14',true);grace=3;}
            let closes_at=grace?shiftCalendarDays(due,grace,timezone):due;
            if(phase==='manual'){closes_at=at('2026-11-10',true);close_origin='manual_close';}
            Object.assign(item,{group_id:item_id,version:1,predecessor_id:null,due_at:due,grace_days:grace,closes_at,close_origin,submission_student_ids:students.slice(0,i%4===0?students.length:Math.max(1,Math.floor(students.length/2)))});
            if(i===4)item.assignment_metadata={quiz:{opaque:true},timed:{seconds:60}};
            item.definition_revision=await definitionRevision(item);
          }
          unit.items.push(item);
          if(u===0&&i===0&&c<8)scenarios[phase]={class_id,unit_id:unit.id,assignment_id:item_id,student_id:students[0],published:isPublished(course,unit,item),participates:canParticipate({course,unit,item,membership:true,eligible:true,now:CLOCK})};
        }
        course.units.push(unit);
      }
      classes.push(course);
    }
    // Do not seed any activity in the named first-participation race class.
    const eligibleByClass=new Map();
    for(const course of classes)for(const unit of course.units)for(const item of unit.items){
      if(course.id===scenarios.race.class_id||!isPublished(course,unit,item)||item.type!=='assignment')continue;
      const accepted_at=Math.min(CLOCK,item.closes_at-1);
      if(!canParticipate({course,unit,item,membership:true,eligible:true,now:accepted_at}))continue;
      if(!eligibleByClass.has(course.id))eligibleByClass.set(course.id,[]);
      for(const student_id of item.submission_student_ids)eligibleByClass.get(course.id).push({course,item,student_id,accepted_at});
    }
    const selected=[],buckets=[...eligibleByClass.values()];
    for(let offset=0;selected.length<profile.events;offset++){
      let added=0;for(const bucket of buckets){if(bucket[offset]){selected.push(bucket[offset]);added++;if(selected.length===profile.events)break;}}
      if(!added)throw new Error('Not enough distinct eligible activity targets');
    }
    selected.sort((a,b)=>a.accepted_at-b.accepted_at);
    for(let n=0;n<profile.events;n++){
      const {course,item,student_id,accepted_at}=selected[n];
      const event_id=id(seed,'event',t,n);
      const command={client_event_id:event_id,class_id:course.id,assignment_id:item.id,version:item.version,definition_revision:item.definition_revision,kind:n%5===0?'started':'submitted',expected_policy_revision:1};
      events.push(validateActivityRecord({student_id,command,acceptance:{event_id,accepted_at,definition_revision:item.definition_revision,activity_epoch:n+1}}));
    }
    const workspace={schema_version:1,teacher_id,revision:1,classes,archive_catalog_revision:1};
    const seen=new Set();
    for(const course of classes)for await(const record of validateClass(classRecords(course),{seen})){void record;}
    yield {version:VERSION,seed,clock:CLOCK,workspace,students,memberships,events,scenarios};
  }
}
