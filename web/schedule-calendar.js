import {scheduleDate,scheduleTimestamp,inclusiveEndDate,rebaseCalendarTimezone} from './schedule-dates.js';
import {lifecycleDate} from './schedule-summary.js';

const items=u=>u?.content_items??u?.items??[...(u?.lessons||[]),...(u?.assignments||[])];
const type=(n,fallback)=>n?.type||n?.kind||fallback;
const name=n=>n?.title||n?.name||'Untitled';
const kindLabel=k=>k[0].toUpperCase()+k.slice(1);
const endOf=(n,k)=>k==='assignment'&&Object.hasOwn(n,'due_at')?n.due_at:n.ends_at;
const leaves=u=>{
  const result=[],seen=new Set();
  function visit(n){if(!n||seen.has(n.id||n))return;seen.add(n.id||n);result.push(n);for(const child of n.replacement_children||[])visit(child);}
  for(const n of items(u))visit(n);
  return result;
};

// The academic boundaries constrain the graph; grace periods and manual
// assignment submission closures never restrict a parent schedule.
export function scheduleConstraints({kind,item,course,timezone=course?.timezone||'UTC',originalTimezone=timezone,now=Date.now()}){
  const unit=kind==='unit'?item:kind==='class'?null:(course?.units||[]).find(u=>leaves(u).some(n=>n.id===item.id));
  const ancestors=kind==='class'?[]:kind==='unit'?[['class',course]]:[['class',course],['unit',unit]];
  const descendants=kind==='class'?(item.units||[]).flatMap(u=>[['unit',u],...leaves(u).map(n=>[type(n,'lesson'),n])]):kind==='unit'?leaves(item).map(n=>[type(n,'lesson'),n]):[];
  function boundary(k,n,side){
    if(!n)return null;
    let value=side==='start'?n.starts_at:endOf(n,k);
    if(value==null)return null;
    const manual=side==='end'&&n.end_origin==='manual_close'&&k!=='assignment';
    if(!manual&&value>now&&timezone!==originalTimezone)value=rebaseCalendarTimezone(value,originalTimezone,timezone);
    return {value,side,label:kindLabel(k)+' '+(side==='start'?'start date':k==='assignment'?'due date':'end date'),name:name(n),kind:k,id:n.id};
  }
  const parents=[...ancestors].reverse().flatMap(([k,n])=>[boundary(k,n,'start'),boundary(k,n,'end')]).filter(Boolean);
  const children=descendants.flatMap(([k,n])=>[boundary(k,n,'start'),boundary(k,n,'end')]).filter(Boolean);
  const strongest=(list,mode)=>list.reduce((best,b)=>!best||(mode==='max'?b.value>best.value:b.value<best.value)?b:best,null);
  const parentStart=strongest(parents.filter(b=>b.side==='start'),'max');
  const parentEnd=strongest(parents.filter(b=>b.side==='end'),'min');
  const childStart=strongest(children,'min'),childEnd=strongest(children,'max');
  const markers=[parentStart,parentEnd].filter(Boolean);
  function limits(side,other){
    const own=other==null?null:{value:other,side:side==='start'?'end':'start',label:side==='start'?(kind==='assignment'?'Assignment due date':'End date'):'Start date',name:'',kind:'self'};
    const lower=strongest([parentStart,side==='end'?childEnd:null,side==='end'?own:null].filter(Boolean),'max');
    const upper=strongest([parentEnd,side==='start'?childStart:null,side==='start'?own:null].filter(Boolean),'min');
    return {lower,upper,markers};
  }
  function allowed(value,side,other){
    if(value==null)return true; // unbounded side (after resolving inheritance)
    const {lower,upper}=limits(side,other);
    return (!lower||value>=lower.value)&&(!upper||value<=upper.value);
  }
  return {parentStart,parentEnd,childStart,childEnd,limits,allowed,markers,
    inherited:side=>(side==='start'?parentStart:parentEnd)?.value??null};
}

const el=(tag,cls='',text='')=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n;};
const formatDate=d=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(d+'T12:00:00Z'));
const dayOffset=(d,n)=>{const date=new Date(d+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+n);return date.toISOString().slice(0,10);};
const monthOffset=(m,n)=>{const date=new Date(m+'-01T12:00:00Z');date.setUTCMonth(date.getUTCMonth()+n);return date.toISOString().slice(0,7);};
const boundaryDate=(b,zone)=>scheduleDate(b.value,zone,b.side==='end');
const describe=(b,zone)=>b.label+(b.name?' · '+b.name:'')+' · '+lifecycleDate(b.value,zone);

// Calendar buttons own interaction; the original inputs retain the existing
// edit/patch contract but are hidden, so invalid dates cannot be typed in.
export function mountScheduleCalendar({period,start,getConstraints,getTimezone,getValue,onChange=()=>{}}){
  const inputs={start,end:period.endInput},clear={start:period.clearStart,end:period.clearEnd};
  const buttons={},panel=el('div','schedule-calendar'),summary=el('div','schedule-calendar-context');
  const status=el('p','schedule-calendar-warning');status.setAttribute('role','status');
  let active=null,month=null;
  panel.hidden=true;
  for(const side of ['start','end']){
    const input=inputs[side],label=side==='start'?'Start date':period.endInput.parentElement.textContent.trim();
    const button=el('button','schedule-calendar-trigger');button.type='button';button.setAttribute('aria-label',label);button.setAttribute('aria-expanded','false');
    input.hidden=true;input.parentElement.after(button);buttons[side]=button;
    button.onclick=()=>{if(active===side){close();return;}active=side;month=null;refresh(true);};
  }
  period.group.append(summary,panel,status);
  function other(side){return getValue(side==='start'?'end':'start');}
  function valueFor(side,date){return getValue(side,date);}
  function canChoose(side,date,constraints){try{return constraints.allowed(valueFor(side,date),side,other(side));}catch{return false;}}
  function close(){const previous=active;active=null;panel.hidden=true;for(const b of Object.values(buttons))b.setAttribute('aria-expanded','false');if(previous)buttons[previous].focus();}
  function choose(date){
    const side=active;if(!canChoose(side,date,getConstraints()))return;
    inputs[side].value=date;inputs[side].dispatchEvent(new Event('input',{bubbles:true}));close();
  }
  function reason(side,bounds){
    const zone=getTimezone(),lines=[];
    if(bounds.lower)lines.push('Earliest: '+describe(bounds.lower,zone));
    if(bounds.upper)lines.push('Latest: '+describe(bounds.upper,zone));
    const child=side==='start'?getConstraints().childStart:getConstraints().childEnd;
    if(child&&[bounds.lower,bounds.upper].some(b=>b?.id===child.id&&b?.value===child.value&&b?.side===child.side))lines.push('To move beyond this limit, change '+child.name+' first.');
    return lines.join(' • ');
  }
  function calendarMonthHasChoices(m,side,constraints){
    const date=m+'-01',count=new Date(Date.UTC(Number(m.slice(0,4)),Number(m.slice(5)),0)).getUTCDate();
    return Array.from({length:count},(_,i)=>dayOffset(date,i)).some(d=>canChoose(side,d,constraints));
  }
  function renderCalendar(constraints){
    const side=active,zone=getTimezone(),bounds=constraints.limits(side,other(side));
    if(!month){
      let date=inputs[side].value||scheduleDate(constraints.inherited(side),zone,side==='end')||scheduleDate(Date.now(),zone);
      if(bounds.lower&&date<boundaryDate(bounds.lower,zone))date=boundaryDate(bounds.lower,zone);
      if(bounds.upper&&date>boundaryDate(bounds.upper,zone))date=boundaryDate(bounds.upper,zone);
      month=date.slice(0,7);
    }
    panel.hidden=false;panel.replaceChildren();
    const head=el('div','schedule-calendar-header'),prev=el('button','','‹'),next=el('button','','›'),heading=el('strong','',new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T12:00:00Z')));
    for(const [b,label,delta] of [[prev,'Previous month',-1],[next,'Next month',1]]){
      b.type='button';b.setAttribute('aria-label',label);
      const target=monthOffset(month,delta),limit=delta<0?bounds.lower:bounds.upper;
      b.disabled=target<'1900-01'||target>'9998-12'||Boolean(limit&&(delta<0?target<boundaryDate(limit,zone).slice(0,7):target>boundaryDate(limit,zone).slice(0,7)))||Boolean(limit&&target===boundaryDate(limit,zone).slice(0,7)&&!calendarMonthHasChoices(target,side,constraints));
      b.onclick=()=>{month=target;renderCalendar(getConstraints());panel.querySelector(delta<0?'[aria-label="Previous month"]':'[aria-label="Next month"]')?.focus();};
    }
    head.append(prev,heading,next);panel.append(head);
    const grid=el('div','schedule-calendar-grid');
    for(const d of ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])grid.append(el('span','schedule-calendar-weekday',d));
    const first=month+'-01',offset=new Date(first+'T12:00:00Z').getUTCDay();
    for(let i=0;i<offset;i++)grid.append(el('span'));
    const count=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).getUTCDate();
    for(let i=0;i<count;i++){
      const d=dayOffset(first,i),marks=constraints.markers.filter(b=>boundaryDate(b,zone)===d),b=el('button','schedule-calendar-day',String(i+1));b.type='button';
      b.disabled=!canChoose(side,d,constraints);
      b.setAttribute('aria-pressed',String(inputs[side].value===d));
      const labels=marks.map(b=>b.label);
      b.setAttribute('aria-label',formatDate(d)+(labels.length?', '+labels.join(', '):'')+(b.disabled?', unavailable':''));
      b.title=b.disabled?reason(side,bounds):labels.join(', ');
      if(marks.length){b.classList.add('schedule-calendar-boundary');b.append(el('span','schedule-calendar-dot','•'));}
      b.onclick=()=>choose(d);grid.append(b);
    }
    panel.append(grid,el('p','schedule-calendar-legend','Crossed-out dates cannot be selected.'));
    for(const b of constraints.markers)panel.append(el('p','schedule-calendar-legend','• '+b.label+': '+formatDate(boundaryDate(b,zone))));
    panel.append(el('p','schedule-calendar-legend',reason(side,bounds)||'Choose a date. Crossed-out dates are unavailable.'));
    const done=el('button','schedule-calendar-done','Close calendar');done.type='button';done.onclick=close;panel.append(done);
  }
  panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}});
  function refresh(focus=false){
    const constraints=getConstraints(),zone=getTimezone();
    for(const side of ['start','end']){
      const date=inputs[side].value,inherited=constraints.inherited(side),b=buttons[side];
      b.textContent=date?formatDate(date):inherited!=null?'Inherits '+formatDate(scheduleDate(inherited,zone,side==='end')):'Not set';
      b.setAttribute('aria-expanded',String(active===side));
      b.disabled=start.disabled;
      clear[side].disabled=start.disabled||!date||!constraints.allowed(inherited,side,other(side));
      clear[side].title=clear[side].disabled&&date?'The inherited date would conflict with this schedule.':'Clear explicit date';
    }
    const lines=[];
    for(const b of constraints.markers)lines.push(b.label+': '+formatDate(boundaryDate(b,zone)));
    if(constraints.childStart)lines.push('Start no later than '+lifecycleDate(constraints.childStart.value,zone)+' ('+constraints.childStart.name+'). Change that item first to move the start later.');
    if(constraints.childEnd)lines.push('End no earlier than '+lifecycleDate(constraints.childEnd.value,zone)+' ('+constraints.childEnd.name+'). Change that item first to move the end earlier.');
    for(const side of ['start','end'])if(inputs[side].value&&clear[side].disabled&&!start.disabled)lines.push('Clearing the '+(side==='end'?period.endInput.parentElement.textContent.trim().toLowerCase(): 'start date')+' would create a scheduling conflict.');
    summary.textContent=lines.join(' • ');
    summary.hidden=!lines.length;
    const a=getValue('start'),b=getValue('end'),valid=constraints.allowed(a,'start',b)&&constraints.allowed(b,'end',a);
    status.textContent=valid?'':'The selected schedule conflicts with the dates above. Change the conflicting dates before saving.';
    status.hidden=valid;
    // Keep the duration control limited to whole weeks whose computed end is
    // valid. The Clear button is the deliberate way to remove a stored end.
    const baseline=scheduleDate(a,zone),range=period.duration;
    if(baseline){
      const maxWeeks=period.maximumWeeks();
      const bounds=constraints.limits('end',a),weekFor=bound=>Math.round((Date.parse(boundaryDate(bound,zone))-Date.parse(baseline))/86400000)+1;
      let min=bounds.lower?Math.max(1,Math.floor(weekFor(bounds.lower)/7)):1;
      let max=bounds.upper?Math.min(maxWeeks,Math.ceil(weekFor(bounds.upper)/7)):maxWeeks;
      const allowedWeek=w=>{try{return canChoose('end',inclusiveEndDate(baseline,w),constraints);}catch{return false;}};
      while(min<=max&&!allowedWeek(min))min++;
      while(max>=min&&!allowedWeek(max))max--;
      range.disabled=start.disabled||min>max;
      if(min<=max){
        range.min=String(min);range.max=String(max);range.value=String(Math.max(min,Math.min(max,Number(range.value)||min)));
        period.setWeekMarks(min,max);
      }else period.setWeekMarks(0,0);
    }else {range.disabled=true;period.setWeekMarks(0,0);}
    if(active){renderCalendar(constraints);if(focus)(panel.querySelector('[aria-pressed="true"]:not(:disabled)')||panel.querySelector('.schedule-calendar-day:not(:disabled)')||panel.querySelector('.schedule-calendar-done'))?.focus();}
    onChange(valid);
    return valid;
  }
  return {refresh,valid:()=>{const c=getConstraints(),a=getValue('start'),b=getValue('end');return c.allowed(a,'start',b)&&c.allowed(b,'end',a);}};
}
