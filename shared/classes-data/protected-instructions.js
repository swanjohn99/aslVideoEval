import {publicVideoFeedback} from './video-feedback.js';
import {canonicalJson} from './contracts.js';

const array=value=>Array.isArray(value)?value:[];
const ordered=values=>values.map(canonicalJson).sort();
const pick=(value,keys)=>Object.fromEntries(keys.filter(k=>value?.[k]!=null).map(k=>[k,value[k]]));
const question=q=>pick(q,['id','timestamp_ms','at_seconds','type','question_type','question','prompt','choices','options']);

function instructionalNotes(comment){
  const notes=publicVideoFeedback(comment.feedback);
  return notes.length?{notes:ordered(notes.map(n=>({...n,clips:ordered(n.clips)})))}:{};
}

function rich(nodes){
  return array(nodes).map(n=>({...pick(n,['type','text','id','name','href']),
    ...(n.children?{children:rich(n.children)}:{})}));
}

export function instructionSnapshot(item){
  const comments=array(item.comments).filter(c=>c&&c.status!=='draft').map(c=>({
    ...pick(c,['id','parent_comment_id','timestamp','timestamp_ms','comment_kind','body','asset_id','image_id','video_asset_id']),
    ...instructionalNotes(c),
    ...(c.rich_text?.length?{rich_text:rich(c.rich_text)}:{}),
    ...(c.question?{question:question(c.question)}:{})
  }));
  const questions=item.assessment?.questions??item.quiz?.questions??item.quiz_questions??[];
  return {type:'assignment',description:item.description??null,asset_id:item.asset_id??null,
    ...(comments.length?{comments:ordered(comments)}:{}),
    ...(questions.length?{questions:ordered(array(questions).map(question))}:{})};
}

export function protectedContentChanged(before,after){
  const collect=node=>{
    if(!node)return [];
    const type=node.library_type||node.type;
    if(type==='assignment')return [{slot:node.slot_id||node.id||'',snapshot:instructionSnapshot(node)}];
    return array(node.units||node.items).flatMap(collect);
  };
  return canonicalJson(ordered(collect(before)))!==canonicalJson(ordered(collect(after)));
}
