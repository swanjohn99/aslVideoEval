// Pure browser-side projection from sanitized class_blobs student_data documents
// into the Student Studio class tree, lessons, and assignments shapes.
// No DOM, Worker, or network I/O.

import {effectiveSchedule,participationWindow} from '../../shared/classes-data/scheduling.js';
import {hasCanonicalQuizQuestions} from '../../shared/classes-data/studio-records.js';

const finite=value=>value===null||value===undefined||value===''?null:
  Number.isFinite(Number(value))?Number(value):null;

function classCategory(course,now){
  const start=finite(course?.starts_at),end=finite(course?.ends_at);
  if(start!==null&&now<start)return 'future';
  if(end!==null&&now>=end)return 'past';
  return 'current';
}

function projectAssessmentFields(assessment, annotations = []){
  const canonicalQuizQuestions = Array.isArray(annotations)
    ? annotations.filter(a => a && a.purpose === 'quizQuestion')
    : [];
  if(canonicalQuizQuestions.length > 0){
    return {
      quiz_question_count:0,
      is_canonical_quiz:true,
      text_response_required:false,
      video_response_required:false,
      extra_time_seconds:null,
      continuous_recording_only:false,
      max_attempts:null
    };
  }
  if(assessment?.type==='quiz'){
    return {
      quiz_question_count:Array.isArray(assessment.questions)?assessment.questions.length:0,
      text_response_required:false,
      video_response_required:false,
      extra_time_seconds:null,
      continuous_recording_only:false,
      max_attempts:1
    };
  }
  if(assessment?.type==='submission'){
    const mode=assessment.response_mode||'choice';
    return {
      quiz_question_count:0,
      response_mode:mode,
      text_response_required:true,
      video_response_required:true,
      extra_time_seconds:assessment.timed_recording?assessment.time_limit_seconds:null,
      continuous_recording_only:Boolean(assessment.continuous_recording),
      max_attempts:assessment.max_attempts??null
    };
  }
  return {
    quiz_question_count:0,
    response_mode:'choice',
    text_response_required:true,
    video_response_required:true,
    extra_time_seconds:null,
    continuous_recording_only:false,
    max_attempts:null
  };
}

function projectStudioTree(courses=[],assets=[],now=Date.now(),{relationship='participating',memberCounts=null,activityByClass=null,includeDrafts=false}={}){
  const isTeacher=relationship==='teaching';
  const allowDrafts=isTeacher&&includeDrafts;
  const visibleNode=node=>Boolean(node&&(allowDrafts||node.publication_state==='published'));
  const assetById=new Map((assets||[]).filter(a=>a?.id).map(a=>[a.id,a]));
  const sortedCourses=[...(courses||[])]
    .filter(visibleNode)
    .sort((a,b)=>String(a.title||'').localeCompare(String(b.title||''))||String(a.id).localeCompare(String(b.id)));

  const unitLessons=[];
  const allAssignments=[];

  const projectedClasses=sortedCourses.map(course=>{
    const courseStart=finite(course.starts_at);
    const courseEnd=finite(course.ends_at);
    const units=(Array.isArray(course.units)?course.units:[])
      .filter(visibleNode)
      .map((unit,unitIndex)=>{
        const {start:unitStart,end:unitEnd}=effectiveSchedule(course,unit);
        const unitStatus=classCategory({starts_at:unitStart,ends_at:unitEnd},now);
        const rawItems=(Array.isArray(unit.items)?unit.items:[])
          .filter(visibleNode);

        const lessons=[];
        const assignments=[];
        const ordered=[];

        function instructionVideo(studyComments) {
          const firstInstructionVideo=studyComments.find(c=>c?.purpose==='instruction'&&c.content?.videos?.length)?.content?.videos?.[0]?.assetId??null;
          const videoAsset=firstInstructionVideo?assetById.get(firstInstructionVideo):null;
          return videoAsset;
        }

        function assignmentActivity(item) {
          const activity=isTeacher?activityByClass?.[course.id]?.[item.id]:null;
          const studentsStarted=Number(activity?.students_started||0);
          const studentsSubmitted=Number(activity?.students_submitted||0);
          return {activity,studentsStarted,studentsSubmitted};
        }

        function baseItemFields(item,itemIndex,itemPubState) {
          return {
            id:item.id,
            unit_id:unit.id,
            class_id:course.id,
            course_name:course.title,
            schedule_timezone:course.timezone||'UTC',
            allow_video_comments:course.allow_video_comments!==false,
            allow_text_comments:course.allow_text_comments!==false,
            unit_title:unit.title,
            title:item.title,
            position:itemIndex,
            publication_state:itemPubState
          };
        }

        function projectLesson(item,itemIndex,{itemPubState,linkedLibrary,studyComments,studyAnnotations}) {
          const {start:effectiveStart,cutoff:endsAt}=participationWindow(course,unit,item);
          const scheduled=effectiveStart!==null&&now<effectiveStart;
          const closed=endsAt!==null&&now>=endsAt;
          const lesson={
            ...baseItemFields(item,itemIndex,itemPubState),
            starts_at:effectiveStart,
            ends_at:endsAt,
            effective_starts_at:effectiveStart,
            scheduled,
            closed,
            can_participate:itemPubState==='published'&&!scheduled&&!closed,
            comments_private:Boolean(item.comments_private),
            ...(isTeacher&&item.comments_private?{review_counts:activityByClass?.[course.id]?.[item.id]?.review_counts||{remaining:0,reviewed:0,unknown:0}}:{}),
            class_blobs:true,
            linked_library:linkedLibrary,
            comments:studyComments,
            annotations:studyAnnotations
          };
          lessons.push(lesson);
          unitLessons.push(lesson);
          ordered.push({kind:'lesson',...lesson,creation_order:itemIndex});
        }

        function assignmentVersion(item,groupId) {
          return {
            group_id:groupId,
            replacement_group_id:groupId,
            version:Number.isSafeInteger(item.version)?item.version:1,
            predecessor_id:item.predecessor_id??null,
            definition_revision:item.definition_revision??null,
            content_revision_id:item.definition_revision??null,
          };
        }

        function assignmentSchedule(item,itemPubState,{effectiveStart,dueAt,closesAt,scheduled,closed}) {
          return {
            starts_at:effectiveStart,
            release_at:effectiveStart??0,
            ends_at:dueAt,
            grace_days:Number.isSafeInteger(item.grace_days)?item.grace_days:0,
            closes_at:closesAt,
            close_origin:item.close_origin??null,
            cutoff_is_scheduled:item.close_origin==='scheduled'||item.closes_at==null||closesAt!==item.closes_at,
            released:itemPubState==='published',
            visible:true,
            scheduled,
            closed,
            can_submit:itemPubState==='published'&&!scheduled&&!closed,
            reason:itemPubState==='draft'?'draft':scheduled?'not_released_yet':closed?'closed':null,
          };
        }

        function projectAssignment(item,itemIndex,{itemPubState,linkedLibrary,studyComments,studyAnnotations}) {
          const {start:effectiveStart,end:dueAt,cutoff:closesAt}=participationWindow(course,unit,item);
          const scheduled=effectiveStart!==null&&now<effectiveStart;
          const closed=closesAt!==null&&now>=closesAt;
          const assessmentFields=projectAssessmentFields(item.assessment, studyAnnotations);
          const videoAsset = instructionVideo(studyComments);
          const groupId=item.group_id??item.id;
          const {activity,studentsStarted,studentsSubmitted} = assignmentActivity(item);
          const assignment={
            ...baseItemFields(item,itemIndex,itemPubState),
            ...assignmentSchedule(item,itemPubState,{effectiveStart,dueAt,closesAt,scheduled,closed}),
            video_filename:videoAsset?.filename??null,
            comments:studyComments,
            annotations:studyAnnotations,
            ...assessmentFields,
            assessment:item.assessment??null,
            ...(isTeacher?{students_started:studentsStarted,students_submitted:studentsSubmitted,student_started:studentsStarted>0,review_counts:activity?.review_counts||{remaining:0,reviewed:0,unknown:0}}:{}),
            ...assignmentVersion(item,groupId),
            class_blobs:true,
            linked_library:linkedLibrary,
            is_assignment:true,
            comments_private:true,
            submission:null,
            evaluation_attempt:null,
            content_lifecycle_active:true
          };
          assignments.push(assignment);
          allAssignments.push(assignment);
          ordered.push({kind:'assignment',...assignment,creation_order:itemIndex});
        }

        rawItems.forEach((item,itemIndex)=>{
          const itemPubState=item.publication_state==='draft'?'draft':'published';
          const linked=node=>node?.reuse_mode==='copy'||node?.source?.mode==='copy'?false:Boolean(node?.library_id||node?.reuse_mode==='link'||node?.source?.mode==='link');
          const linkedLibrary=linked(item)||linked(unit)||linked(course);
          const studyComments=Array.isArray(item.comments)?item.comments.map(c=>({...c})):[];
          const studyAnnotations=Array.isArray(item.annotations)?item.annotations.map(a=>({...a})):[];
          if(item.type==='lesson'){
            projectLesson(item,itemIndex,{itemPubState,linkedLibrary,studyComments,studyAnnotations});
          }else if(item.type==='assignment'){
            projectAssignment(item,itemIndex,{itemPubState,linkedLibrary,studyComments,studyAnnotations});
          }
        });

        // Nest replacement versions under their earliest visible group root.
        const rootByGroup=new Map();
        const childrenByRoot=new Map();
        const nestedChildIds=new Set();
        for(const assignment of assignments){
          const groupKey=assignment.group_id||assignment.id;
          const existingRoot=rootByGroup.get(groupKey);
          if(!existingRoot){
            rootByGroup.set(groupKey,assignment);
          }else{
            const list=childrenByRoot.get(existingRoot.id)||[];
            list.push({...assignment,kind:'assignment'});
            childrenByRoot.set(existingRoot.id,list);
            nestedChildIds.add(assignment.id);
          }
        }
        const content_items=ordered
          .filter(entry=>entry.kind!=='assignment'||!nestedChildIds.has(entry.id))
          .map(entry=>entry.kind==='assignment'
            ?{...entry,replacement_children:(childrenByRoot.get(entry.id)||[]).sort((a,b)=>(a.version||0)-(b.version||0))}
            :entry);

        return {
          id:unit.id,
          class_id:course.id,
          title:unit.title,
          position:unitIndex,
          publication_state:unit.publication_state==='draft'?'draft':'published',
          starts_at:unitStart,
          ends_at:unitEnd,
          effective_starts_at:unitStart,
          status:unitStatus,
          lessons,
          assignments,
          content_items
        };
      });

    return {
      id:course.id,
      name:course.title,
      title:course.title,
      relationship,
      publication_state:course.publication_state==='draft'?'draft':'published',
      status:classCategory({starts_at:courseStart,ends_at:courseEnd},now),
      starts_at:courseStart,
      ends_at:courseEnd,
      schedule_timezone:course.timezone||'UTC',
      submission_deadline_time:course.deadline_time||'23:59',
      allow_content_export:course.allow_content_export===true,
      ...(isTeacher?{member_count:Number(memberCounts?.get?.(course.id)??course.member_count??0)}:{}),
      content_lifecycle_active:true,
      units
    };
  });

  return {
    classes:projectedClasses,
    assignments:allAssignments,
    unit_lessons:unitLessons,
    assets:[...(assets||[])]
  };
}

export function projectStudentStudioData(courses=[],assets=[],now=Date.now()){
  const {classes,...rest}=projectStudioTree(courses,assets,now,{relationship:'participating'});
  return {classes_participating:classes,...rest};
}

export function projectTeacherStudioData(courses=[],assets=[],now=Date.now(),{memberCounts=null,activityByClass=null,includeDrafts=false}={}){
  const {classes,...rest}=projectStudioTree(courses,assets,now,{relationship:'teaching',memberCounts,activityByClass,includeDrafts});
  return {classes_teaching:classes,...rest};
}

export function findTeacherStudioDraftTarget(courses=[],assets=[],target={},now=Date.now(),{memberCounts=null,activityByClass=null}={}){
  const {classId=null,unitId=null,lessonId=null,assignmentId=null}=target||{};
  if(!lessonId&&!assignmentId)return null;
  const full=projectTeacherStudioData(courses,assets,now,{memberCounts,activityByClass,includeDrafts:true});
  for(const course of full.classes_teaching||[]){
    if(classId&&course.id!==classId)continue;
    for(const unit of course.units||[]){
      if(unitId&&unit.id!==unitId)continue;
      if(lessonId){
        const lesson=(unit.lessons||[]).find(item=>item.id===lessonId);
        if(lesson){
          const isDraft=course.publication_state==='draft'||unit.publication_state==='draft'||lesson.publication_state==='draft';
          return {course,unit,item:lesson,kind:'lesson',isDraft};
        }
      }
      if(assignmentId){
        const assignment=(unit.assignments||[]).find(item=>item.id===assignmentId);
        if(assignment){
          const isDraft=course.publication_state==='draft'||unit.publication_state==='draft'||assignment.publication_state==='draft';
          return {course,unit,item:assignment,kind:'assignment',isDraft};
        }
      }
    }
  }
  return null;
}
