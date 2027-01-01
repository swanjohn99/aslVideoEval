// Teacher-only controls. Keep list state in the current Studio session.
const find = (root, selector) => root.querySelector(selector);
const template = id => document.getElementById(id).content.firstElementChild.cloneNode(true);
const contains = (value, query) => value.toLowerCase().includes(query.trim().toLowerCase());

function filterButtons(root, labels, states, active, change) {
  const buttons = labels.map(([key, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.filter = key;
    button.setAttribute('aria-pressed', String(active === key));
    button.textContent = label + ' ' + (key === 'all' ? states.length : states.filter(s => s === key).length);
    button.onclick = () => {
      change(key);
      find(root, '[data-filter="' + key + '"]')?.focus({preventScroll:true});
    };
    return button;
  });
  root.replaceChildren(...buttons);
}

const assignmentFilters = [['all','All'],['pending','Needs review'],['done','All reviewed'],['empty','No submissions']];
const studentFilters = [['all','All'],['pending','Needs review'],['done','Reviewed']];

export function assignmentStatus(item) {
  const {remaining=0, reviewed=0, unknown=0} = item.review_counts || {};
  if (unknown) return {key:'unknown',label:'Pending refresh'};
  const pending = Math.max(remaining, (item.students_submitted || 0) - reviewed);
  if (pending) return {key:'pending',label:pending+' to review'};
  return reviewed ? {key:'done',label:'✓ All reviewed'} : {key:'empty',label:'No submissions'};
}

export function startDate(item) {
  if (!Number.isSafeInteger(item.starts_at)) return '';
  return 'Starts ' + new Intl.DateTimeFormat('en-US', {
    month:'short', day:'numeric', year:'numeric', timeZone:item.schedule_timezone || 'UTC'
  }).format(item.starts_at);
}

export function mountEvaluationList(root, refresh) {
  const views = new Map();
  const search = find(root,'#evaluation-search');
  const course = find(root,'#evaluation-course');
  const sort = find(root,'#evaluation-sort');
  const filters = find(root,'.evaluation-filters');
  let view;
  search.oninput = () => { view.query = search.value; refresh(); };
  course.onchange = () => { view.course = course.value; refresh(); };
  sort.onclick = () => { view.newest = !view.newest; refresh(); };
  return (kind, entries) => {
    if (!views.has(kind)) views.set(kind,{query:'',course:'',newest:true,status:'all'});
    view = views.get(kind);
    const classes = new Map(entries.map(({item}) => [item.class_id,item.course_name]));
    if (!classes.has(view.course)) view.course = '';
    course.replaceChildren(new Option('All classes',''), ...Array.from(classes, ([id,name]) => new Option(name,id)));
    course.value = view.course;
    search.placeholder = kind === 'lessons' ? 'Find lesson or unit' : 'Find assignment or unit';
    search.setAttribute('aria-label',search.placeholder);
    if (search.value !== view.query) search.value = view.query;
    sort.textContent = 'Sort by start date ' + (view.newest ? '↓ Newest first' : '↑ Oldest first');
    const matches = entries.filter(({item}) => (!view.course || item.class_id === view.course) &&
      contains([item.title,item.unit_title].join(' '),view.query));
    filters.hidden = kind === 'lessons';
    if (!filters.hidden) {
      filterButtons(filters,assignmentFilters,matches.map(({item}) => assignmentStatus(item).key),view.status,
        key => { view.status = key; refresh(); });
    }
    return matches.filter(({item}) => view.status === 'all' || assignmentStatus(item).key === view.status)
      .sort((a,b) => {
        const x = a.item.starts_at, y = b.item.starts_at;
        if (x == null || y == null) return Number(x == null) - Number(y == null);
        return view.newest ? y-x : x-y;
      });
  };
}

function studentButton(row, assignment) {
  const button = template('evaluation-student-template');
  button.dataset.studentToggle = row.studentId;
  find(button,'.evaluation-avatar').textContent = row.studentName.split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase();
  find(button,'strong').textContent = row.studentName;
  find(button,'small').textContent = row.detail;
  find(button,'.evaluation-state').textContent = assignment
    ? row.reviewed ? '✓ Reviewed' : 'Needs review'
    : row.count === 1 ? '1 comment' : row.count+' comments';
  return button;
}

// Keep the controls alive across background synchronization. Only the open
// student needs video tiles and reply controls.
export function createStudentList({isTeacher,embedded,review,report,select}) {
  if (!isTeacher || embedded) return null;
  const controls = template('evaluation-students-template');
  const search = find(controls,'input');
  const filters = find(controls,'.evaluation-filters');
  const summary = find(controls,'.evaluation-summary');
  const empty = find(controls,'.evaluation-empty');
  const rows = document.createElement('div');
  rows.className = 'evaluation-rows';
  let item, groups, status = 'all', open = null, saving = false, initial = true;
  const matches = row => contains(row.studentName,search.value);
  function updateSummary(assignment,found) {
    const reviewed = groups.filter(row=>row.reviewed).length;
    if (assignment) {
      summary.dataset.reviewCount = reviewed;
      summary.textContent = reviewed+' of '+groups.length+' students reviewed';
      if (groups.length) {
        const progress=document.createElement('progress');
        progress.max=groups.length;
        progress.value=reviewed;
        progress.setAttribute('aria-label','Students reviewed');
        summary.append(progress);
      }
      filterButtons(filters,studentFilters,found.map(row=>row.reviewed?'done':'pending'),status,
        key=>{status=key; open=null; draw();});
    } else {
      delete summary.dataset.reviewCount;
      summary.textContent = item.comments_private ? 'Students can’t see one another’s comments.' : 'Students can see one another’s comments.';
    }
    filters.hidden = !assignment || !groups.length;
    search.hidden = !groups.length;
  }
  function renderDetails(section,row,visible,index) {
    const assignment=item.is_assignment;
    row.render(section);
    const actions = document.createElement('div');
    actions.className = 'evaluation-actions';
    const next = visible[(index+1)%visible.length];
    if (assignment) {
      const toggle = document.createElement('button');
      toggle.type='button';
      toggle.dataset.reviewToggle=row.studentId;
      toggle.className='primary';
      toggle.textContent=row.reviewed?'Reopen review':'Mark review done';
      toggle.disabled=saving;
      toggle.onclick=async()=>{
        if (saving) return;
        const target=item;
        saving=toggle.disabled=true;
        try {
          await review(target,row);
          if (item!==target || (open && open!==row.studentId)) return;
          const pending=visible.slice(index+1).concat(visible.slice(0,index)).find(other=>!other.reviewed);
          open=(!row.reviewed && pending ? pending : next).studentId;
        } catch (error) {
          if(item===target) report(error);
        } finally {
          saving=false;
          if(item===target) draw(true);
        }
      };
      actions.append(toggle);
    }
    if (visible.length>1) {
      const advance = document.createElement('button');
      advance.type='button';
      advance.dataset.nextStudent=next.studentId;
      advance.textContent='Next student ›';
      advance.onclick=()=>{open=next.studentId;draw(true);};
      actions.append(advance);
    }
    section.append(actions);
  }
  function draw(focus=false) {
    const assignment = item.is_assignment;
    const found = groups.filter(matches);
    const visible = found.filter(row=>status==='all'||status===(row.reviewed?'done':'pending'));
    updateSummary(assignment,found);
    empty.hidden = Boolean(visible.length);
    empty.textContent = !groups.length ? assignment?'No submissions yet.':'No comments yet.' :
      status==='pending'&&!search.value?'All caught up.':'No matching students.';
    if (!visible.some(row=>row.studentId===open)) open=null;
    rows.replaceChildren();
    for (const [index,row] of visible.entries()) {
      const section = document.createElement('section');
      section.className = 'unit-student-group'+(row.reviewed?' is-reviewed':'');
      section.dataset.studentId = row.studentId;
      const button = studentButton(row,assignment);
      const expanded = open===row.studentId;
      button.setAttribute('aria-expanded',String(expanded));
      button.onclick = () => {
        open=expanded?null:row.studentId;
        draw(true);
        if (expanded) rows.querySelectorAll('[data-student-toggle]')[index]?.focus({preventScroll:true});
      };
      section.append(button);
      if (expanded) {
        renderDetails(section,row,visible,index);
      }
      rows.append(section);
    }
    if (focus && open) {
      select(visible.find(row=>row.studentId===open));
      const button=find(rows,'[aria-expanded="true"]');
      button.focus({preventScroll:true});
      button.closest('section').scrollIntoView({block:'nearest'});
    } else if (focus && !visible.length) search.focus();
  }
  search.oninput=()=>{open=null;draw();};
  return (fragment,entry,students)=>{
    if(item?.id!==entry.id){
      search.value='';
      status='all';
      open=null;
      initial=true;
    }
    item=entry;
    groups=students;
    if (initial && groups.length) {
      initial=false;
      if (groups.length===1 && entry.is_assignment) open=groups[0].studentId;
    }
    draw();
    fragment.append(controls,rows);
  };
}
