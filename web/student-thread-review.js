export function groupStudentReviews(comments,threads){
  const byStudent=new Map();
  for(const item of comments||[]){
    if(item.is_teacher||item.is_prompt||item.status==='draft'||!item.author_id)continue;
    let group=byStudent.get(item.author_id);
    if(!group){group={student_id:item.author_id,student_name:item.author_name||'Student',items:[],latest:0,reviewed_at:null};byStudent.set(item.author_id,group);}
    group.items.push(item);
    group.latest=Math.max(group.latest,Number(item.created_at)||0);
  }
  const state=new Map((threads||[]).map(t=>[t.student_id,t]));
  for(const group of byStudent.values()){
    const thread=state.get(group.student_id);
    group.reviewed_at=thread?.reviewed_at??null;
    group.student_revision=thread?.student_revision;
    group.items.sort((a,b)=>(Number(a.created_at)||0)-(Number(b.created_at)||0)||String(a.id).localeCompare(String(b.id)));
  }
  return [...byStudent.values()].sort((a,b)=>Number(a.reviewed_at!=null)-Number(b.reviewed_at!=null)||
    (a.reviewed_at!=null?b.reviewed_at-a.reviewed_at:b.latest-a.latest)||
    a.student_name.localeCompare(b.student_name)||String(a.student_id).localeCompare(String(b.student_id)));
}
export function reviewCounts(groups){
  const reviewed=groups.filter(g=>g.reviewed_at!=null).length;
  return {remaining:groups.length-reviewed,reviewed,unknown:0};
}
export function reviewCountLabel(counts){
  if(!counts)return '';
  if(counts.unknown>0)return 'Review count pending refresh';
  if(counts.remaining>0)return counts.remaining+' remaining';
  return counts.reviewed>0?'All reviewed':'0 remaining';
}
