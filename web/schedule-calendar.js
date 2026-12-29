import {scheduleDate,classDateError} from './schedule-dates.js';
import {cloneHtmlTemplate} from './classes-data/views/controls.js';
// The calendar renders shared business-rule constraints; no independent date policy.
export {scheduleConstraints} from '../shared/classes-data/scheduling.js';

const el=(tag,cls='',text='')=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text)n.textContent=text;return n;};
const formatDate=d=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(d+'T12:00:00Z'));
const dayOffset=(d,n)=>{const date=new Date(d+'T12:00:00Z');date.setUTCDate(date.getUTCDate()+n);return date.toISOString().slice(0,10);};
const monthOffset=(m,n)=>{const date=new Date(m+'-01T12:00:00Z');date.setUTCMonth(date.getUTCMonth()+n);return date.toISOString().slice(0,7);};
const boundaryDate=(b,zone)=>scheduleDate(b.value,zone,b.side==='end');
// Only describe the actual violated boundary, not every possible limit or item title.
export function blockedDateReason(value,side,other,constraints,zone){
  const blocked=constraints.violations(value,side,other);
  if(!blocked.length)return 'Blocked because this date is unavailable.';
  return 'Blocked because '+blocked.map(b=>{
    const subject=b.kind==='self'?'this item':b===constraints.parentStart||b===constraints.parentEnd?'the parent '+b.kind:'one of the '+b.kind+'s';
    return subject+' '+(b.side==='start'?'starts':'ends')+' on '+formatDate(boundaryDate(b,zone));
  }).join(' and ')+'.';
}

// Calendar buttons own interaction; the original inputs retain the existing
// edit/patch contract but are hidden, so invalid dates cannot be typed in.
export function mountScheduleCalendar({period,start,getConstraints,getTimezone,getValue,parentLabel=null,onChange=()=>{}}){
  const inputs={start,end:period.endInput},clear={start:period.clearStart,end:period.clearEnd};
  const buttons={},panel=cloneHtmlTemplate('schedule-calendar-template');
  const status=cloneHtmlTemplate('schedule-calendar-warning-template');
  const prev=panel.querySelector('[data-calendar-month="previous"]'),next=panel.querySelector('[data-calendar-month="next"]'),heading=panel.querySelector('.schedule-calendar-header strong');
  const grid=panel.querySelector('.schedule-calendar-grid'),weekdays=Array.from(grid.children),done=panel.querySelector('.schedule-calendar-done');
  let markerLegends=[];
  done.onclick=close;
  let active=null,month=null;
  panel.hidden=true;
  for(const side of ['start','end']){
    const input=inputs[side],label=side==='start'?'Start date':period.endInput.parentElement.textContent.trim();
    const button=cloneHtmlTemplate('schedule-calendar-trigger-template');button.setAttribute('aria-label',label);
    input.hidden=true;input.parentElement.after(button);buttons[side]=button;
    button.onclick=()=>{if(active===side){close();return;}active=side;month=null;refresh(true);};
  }
  if(period.classSchedule){
    panel.querySelector('.schedule-calendar-legend').remove();
    period.group.append(status,panel);
  }else period.group.append(panel,status);
  function other(side){return getValue(side==='start'?'end':'start');}
  function valueFor(side,date){return getValue(side,date);}
  function canChoose(side,date,constraints){
    // Class conflicts are reported after selection, including across month boundaries.
    if(period.classSchedule)return true;
    try{return constraints.allowed(valueFor(side,date),side,other(side));}catch{return false;}
  }
  function close(){const previous=active;active=null;panel.hidden=true;for(const b of Object.values(buttons))b.setAttribute('aria-expanded','false');if(previous)buttons[previous].focus();}
  function choose(date){
    const side=active;if(!canChoose(side,date,getConstraints()))return;
    inputs[side].value=date;inputs[side].dispatchEvent(new Event('input',{bubbles:true}));close();
  }
  function calendarMonthHasChoices(m,side,constraints){
    const date=m+'-01',count=new Date(Date.UTC(Number(m.slice(0,4)),Number(m.slice(5)),0)).getUTCDate();
    return Array.from({length:count},(_,i)=>dayOffset(date,i)).some(d=>canChoose(side,d,constraints));
  }
  function updateMonthButtons(bounds,zone,side,constraints) {
    for(const [b,delta] of [[prev,-1],[next,1]]){
      const target=monthOffset(month,delta),limit=delta<0?bounds.lower:bounds.upper;
      b.disabled=target<'1900-01'||target>'9998-12'||Boolean(limit&&(delta<0?target<boundaryDate(limit,zone).slice(0,7):target>boundaryDate(limit,zone).slice(0,7)))||Boolean(limit&&target===boundaryDate(limit,zone).slice(0,7)&&!calendarMonthHasChoices(target,side,constraints));
      b.onclick=()=>{month=target;renderCalendar(getConstraints());b.focus();};
    }
  }

  function renderCalendar(constraints){
    const side=active,zone=getTimezone(),bounds=period.classSchedule?{lower:null,upper:null}:constraints.limits(side,other(side));
    if(!month){
      let date=inputs[side].value||scheduleDate(constraints.inherited(side),zone,side==='end')||scheduleDate(Date.now(),zone);
      if(bounds.lower&&date<boundaryDate(bounds.lower,zone))date=boundaryDate(bounds.lower,zone);
      if(bounds.upper&&date>boundaryDate(bounds.upper,zone))date=boundaryDate(bounds.upper,zone);
      month=date.slice(0,7);
    }
    panel.hidden=false;
    grid.replaceChildren(...weekdays);
    for(const legend of markerLegends)legend.remove();
    markerLegends=[];
    heading.textContent=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(month+'-01T12:00:00Z'));
    updateMonthButtons(bounds,zone,side,constraints);
    const first=month+'-01',offset=new Date(first+'T12:00:00Z').getUTCDay();
    for(let i=0;i<offset;i++)grid.append(el('span'));
    const count=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).getUTCDate();
    for(let i=0;i<count;i++){
      const d=dayOffset(first,i),marks=constraints.markers.filter(b=>boundaryDate(b,zone)===d),b=el('button','schedule-calendar-day',String(i+1));b.type='button';
      const blocked=!canChoose(side,d,constraints);
      if(blocked)b.setAttribute('aria-disabled','true');
      b.setAttribute('aria-pressed',String(inputs[side].value===d));
      const labels=marks.map(b=>b.label);
      let explanation='';
      if(blocked){
        try{explanation=blockedDateReason(valueFor(side,d),side,other(side),constraints,zone);}
        catch{explanation='Blocked because this date is unavailable.';}
      }
      b.setAttribute('aria-label',formatDate(d)+(labels.length?', '+labels.join(', '):'')+(blocked?', '+explanation:''));
      // aria-disabled keeps the button hoverable and focusable; choose() still
      // enforces the actual constraint for every activation.
      b.title=blocked?explanation:labels.join(', ');
      if(marks.length){b.classList.add('schedule-calendar-boundary');b.append(el('span','schedule-calendar-dot','•'));}
      b.onclick=()=>{if(!blocked)choose(d);};grid.append(b);
    }
    markerLegends=constraints.markers.map(b=>el('p','schedule-calendar-legend','• '+b.label+': '+formatDate(boundaryDate(b,zone))));
    done.before(...markerLegends);
  }
  panel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();}});
  let errorSide='end';
  function warning(){
    const c=getConstraints(),a=getValue('start'),b=getValue('end'),zone=getTimezone();
    if(period.classSchedule){
      const message=classDateError(scheduleDate(a,zone),scheduleDate(b,zone,true));
      errorSide=a==null?'start':'end';
      if(message)return message;
      for(const side of ['start','end']){
        const value=side==='start'?a:b;
        const [conflict]=c.violations(value,side,other(side));
        if(!conflict)continue;
        errorSide=side;
        if(conflict.kind==='self')return 'The class must end after it starts.';
        const relation=side==='start'?'after':'before';
        return 'The class cannot '+side+' '+relation+' the '+conflict.label.toLowerCase()+' on '+formatDate(boundaryDate(conflict,zone))+'.';
      }
      return '';
    }
    return c.allowed(a,'start',b)&&c.allowed(b,'end',a)?'':'Resolve conflicting schedule dates before saving.';
  }
  function refresh(focus=false){
    const constraints=getConstraints(),zone=getTimezone();
    for(const side of ['start','end']){
      const date=inputs[side].value,inherited=constraints.inherited(side),b=buttons[side];
      b.textContent=date?formatDate(date):inherited!=null?formatDate(scheduleDate(inherited,zone,side==='end')):'Not set';
      if(!date&&inherited!=null&&parentLabel){
        const inheritance=cloneHtmlTemplate('schedule-calendar-inheritance-template');inheritance.textContent='Same as '+parentLabel;b.append(inheritance);
        b.title='Automatically follows the parent '+parentLabel+' '+(side==='start'?'start date':'end date')+'.';
      }else b.removeAttribute('title');
      b.setAttribute('aria-expanded',String(active===side));
      b.disabled=start.disabled;
      clear[side].disabled=start.disabled||!date||!constraints.allowed(inherited,side,other(side));
      clear[side].title=clear[side].disabled&&date?'The inherited date would conflict with this schedule.':'Clear explicit date';
    }
    const a=getValue('start');
    status.textContent=warning();
    const valid=!status.textContent;
    status.hidden=valid;
    const baseline=scheduleDate(a,zone),range=period.duration;
    if(baseline){
      const maxWeeks=period.maximumWeeks();
      const bounds=constraints.limits('end',a),weekFor=bound=>Math.round((Date.parse(boundaryDate(bound,zone))-Date.parse(baseline))/86400000)+1;
      let min=bounds.lower?Math.max(1,Math.floor(weekFor(bounds.lower)/7)):1;
      let max=bounds.upper?Math.min(maxWeeks,Math.ceil(weekFor(bounds.upper)/7)):maxWeeks;
      const allowedWeek=w=>{try{return constraints.allowed(valueFor('end',period.sliderEnd(baseline,w)),'end',a);}catch{return false;}};
      while(min<=max&&!allowedWeek(min))min++;
      while(max>=min&&!allowedWeek(max))max--;
      range.disabled=start.disabled||min>max;
      if(min<=max){
        range.min=String(min);range.max=String(max);range.value=String(Math.max(min,Math.min(max,Number(range.value)||min)));
        period.setWeekMarks(min,max);
      }else period.setWeekMarks(0,0);
    }else {range.disabled=true;period.setWeekMarks(0,0);}
    if(active){renderCalendar(constraints);if(focus)(panel.querySelector('[aria-pressed="true"]:not([aria-disabled="true"]):not(:disabled)')||panel.querySelector('.schedule-calendar-day:not([aria-disabled="true"]):not(:disabled)')||panel.querySelector('.schedule-calendar-done'))?.focus();}
    onChange(valid);
    return valid;
  }
  return {refresh,valid:()=>!warning(),focusError(){
    refresh();
    buttons[errorSide].focus();
    status.scrollIntoView({block:'nearest'});
  }};
}
