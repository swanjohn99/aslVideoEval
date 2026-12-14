// Pure, JSON-native per-class projections for Student Studio and Teacher Studio.
// No browser or Worker I/O.
import {publicAssessment} from './instructional-content.js';
import {own} from './contracts.js';
import {publicVideoFeedback} from './video-feedback.js';
import {participationWindow,scheduleStatus} from './scheduling.js';

const arrays=v=>Array.isArray(v)?v:[];

// The academic end is distinct from the end of assignment participation.
export function hasClassEnded(course,now=Date.now()){
  return Boolean(course&&course.publication_state!=='draft'&&course.ends_at!=null&&course.ends_at<=now);
}

// Share the exact participation test between archival and teacher presentation.
export function* openPublishedAssignments(course,now=Date.now()){
  for(const unit of arrays(course?.units)){
    if(unit?.publication_state!=='published')continue;
    for(const item of arrays(unit.items)){
      if(item?.type!=='assignment'||item.publication_state!=='published')continue;
      const {start,end,cutoff}=participationWindow(course,unit,item);
      const status=scheduleStatus({start,due:end,cutoff},now);
      if(status==='open'||status==='late')yield {unitId:unit.id,itemId:item.id,cutoff};
    }
  }
}

export function isInactiveClass(course,now=Date.now()){
  if(!hasClassEnded(course,now))return false;
  return openPublishedAssignments(course,now).next().done;
}

function projectStudentStudyComments(comments){
  if(!Array.isArray(comments))return null;
  const visible=[];
  for(const c of comments){
    if(!c||typeof c!=='object'||c.status==='draft')continue;
    const next={...c};
    if(next.question&&typeof next.question==='object'){
      const {correct_choice,correct_answer,...pubQuestion}=next.question;
      void correct_choice;void correct_answer;
      next.question=pubQuestion;
    }
    if(own(c,'feedback'))next.feedback=publicVideoFeedback(c.feedback);
    visible.push(next);
  }
  return visible;
}

function projectStudentItem(item){
  if(!item||item.publication_state!=='published')return null;
  const base={
    id:item.id,
    type:item.type,
    title:item.title,
    publication_state:'published',
    starts_at:item.starts_at??null,
    ends_at:item.ends_at??null
  };
  // Preserve old prompts when present; don't create them on comment-native items.
  if(own(item,'description'))base.description=item.description;
  if(own(item,'asset_id'))base.asset_id=item.asset_id;
  if(own(item,'video_replaced_at'))base.video_replaced_at=item.video_replaced_at;
  if(own(item,'comments')&&Array.isArray(item.comments)){
    base.comments=projectStudentStudyComments(item.comments);
  }
  if(own(item,'start_origin'))base.start_origin=item.start_origin;
  if(own(item,'end_origin'))base.end_origin=item.end_origin;
  if(item.type==='lesson'){
    base.comments_private=Boolean(item.comments_private);
  }
  if(item.type==='assignment'){
    base.group_id=item.group_id;
    base.version=item.version;
    base.predecessor_id=item.predecessor_id??null;
    base.grace_days=item.grace_days??0;
    base.closes_at=item.closes_at??null;
    base.close_origin=item.close_origin??null;
    base.definition_revision=item.definition_revision;
    if(item.source_deleted===true)base.source_deleted=true;
    if(own(item,'assessment')&&item.assessment!=null){
      base.assessment=publicAssessment(item.assessment);
    }
  }
  return base;
}

function projectStudentUnit(unit){
  if(!unit||unit.publication_state!=='published')return null;
  const result={
    id:unit.id,
    title:unit.title,
    publication_state:'published',
    starts_at:unit.starts_at??null,
    ends_at:unit.ends_at??null,
    items:arrays(unit.items).map(projectStudentItem).filter(Boolean)
  };
  if(own(unit,'start_origin'))result.start_origin=unit.start_origin;
  if(own(unit,'end_origin'))result.end_origin=unit.end_origin;
  return result;
}

// Sanitized student-facing class document.
// Returns null for draft classes; strips drafts, teacher notes, favorites/tags,
// rosters (submission_student_ids), and quiz answer keys (correct_choice).
export function projectStudentClass(course){
  if(!course||course.publication_state!=='published')return null;
  const result={
    id:course.id,
    title:course.title,
    publication_state:'published',
    starts_at:course.starts_at??null,
    ends_at:course.ends_at??null,
    timezone:course.timezone,
    deadline_time:course.deadline_time,
    units:arrays(course.units).map(projectStudentUnit).filter(Boolean)
  };
  for(const key of ['allow_video_comments','allow_text_comments','video_retention_days','allow_content_export'])if(own(course,key))result[key]=course[key];
  if(own(course,'start_origin'))result.start_origin=course.start_origin;
  if(own(course,'end_origin'))result.end_origin=course.end_origin;
  return result;
}

// Teacher Studio view filter: shows published (active and ended/inactive) classes
// and hides all draft classes, units, and items while keeping teacher fields intact.
export function filterTeacherStudioClasses(classes){
  return arrays(classes)
    .filter(c=>c&&c.publication_state==='published')
    .map(c=>({
      ...c,
      units:arrays(c.units)
        .filter(u=>u&&u.publication_state==='published')
        .map(u=>({
          ...u,
          items:arrays(u.items).filter(i=>i&&i.publication_state==='published')
        }))
    }));
}

function collectDescriptionAssetIds(node,out){
  if(!node||typeof node!=='object')return;
  if(Array.isArray(node)){
    for(const child of node)collectDescriptionAssetIds(child,out);
    return;
  }
  if(node.type==='attachment'&&typeof node.id==='string'&&node.id.startsWith('attachment:')){
    out.add(node.id);
  }
  if(typeof node.asset_id==='string'&&node.asset_id.trim()){
    out.add(node.asset_id.trim());
  }
  if(Array.isArray(node.children))collectDescriptionAssetIds(node.children,out);
}

// Extracts deduplicated, sorted published asset and rich-text attachment IDs
// from a projected student class document (runs in the browser Web Worker).
export function collectStudentAssetIds(studentCourse){
  if(!studentCourse||studentCourse.publication_state!=='published')return [];
  const ids=new Set();
  for(const unit of arrays(studentCourse.units)){
    if(!unit||unit.publication_state!=='published')continue;
    for(const item of arrays(unit.items)){
      if(!item||item.publication_state!=='published')continue;
      if(typeof item.asset_id==='string'&&item.asset_id.trim())ids.add(item.asset_id.trim());
      if(item.description!=null)collectDescriptionAssetIds(item.description,ids);
      for(const c of arrays(item.comments)){
        if(!c||c.status==='draft')continue;
        if(typeof c.asset_id==='string'&&c.asset_id.trim())ids.add(c.asset_id.trim());
        if(c.description!=null)collectDescriptionAssetIds(c.description,ids);
        if(c.body!=null)collectDescriptionAssetIds(c.body,ids);
        if(c.rich_text!=null)collectDescriptionAssetIds(c.rich_text,ids);
        for(const entry of publicVideoFeedback(c.feedback))
          for(const clip of entry.clips)ids.add(clip.asset_id);
      }
    }
  }
  return [...ids].sort();
}

// Structural validation for a decompressed student_data blob in the browser.
export function validateStudentClass(course){
  if(!course||typeof course!=='object'||Array.isArray(course))throw new Error('Invalid student class document');
  if(typeof course.id!=='string'||!course.id.trim())throw new Error('Invalid student class ID');
  if(typeof course.title!=='string'||!course.title.trim())throw new Error('Invalid student class title');
  if(course.publication_state!=='published')throw new Error('Student class must be published');
  if(!Array.isArray(course.units))throw new Error('Invalid student class units');
  for(const unit of course.units){
    if(!unit||typeof unit!=='object'||typeof unit.id!=='string'||!unit.id.trim()||!Array.isArray(unit.items)){
      throw new Error('Invalid student unit');
    }
    for(const item of unit.items){
      if(!item||typeof item!=='object'||typeof item.id!=='string'||!item.id.trim()||
        (item.type!=='lesson'&&item.type!=='assignment')){
        throw new Error('Invalid student item');
      }
    }
  }
  return course;
}

