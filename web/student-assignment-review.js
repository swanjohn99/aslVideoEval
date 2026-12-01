import {renderVideoTextContent} from './teaching-description.js';
import {attachPlaybackSpeedControls} from './playback-speed.js';

const node=(tag,text)=>{const item=document.createElement(tag);if(text!=null)item.textContent=text;return item;};
// Historical review never mounts a recorder, attempt timer or quiz checkpoints.
// Do not cache review/answer keys in assignment-agnostic browser storage.
export async function mountStudentAssignmentReview(root,assignment,storage,payload=null){
  root.textContent='Loading your assignment review…';
  try{
    const accountId=storage.user.id;
    const current=()=>root.isConnected&&storage.user?.id===accountId;
    const review=payload||await storage.request('/api/student/assignments/'+encodeURIComponent(assignment.id)+'/review');
    if(!root.isConnected||storage.user?.id!==accountId)return;
    root.replaceChildren();
    root.dataset.reviewIdentity=JSON.stringify([accountId,review.assignment_id,review.content_revision_id,review.bundle_id]);
    root.append(node('h2',review.definition.title),node('p',review.corrections_released?'Submitted assignment review':'Original assignment · responses are closed'));
    const description=node('div');root.append(description);
    const videos=[];
    async function video(asset,label){
      if(!asset||!current())return;
      const section=node('section');section.append(node('h3',label));
      const player=node('video');player.controls=true;player.playsInline=true;player.preload='metadata';
      player.style.cssText='width:100%;max-height:55vh';section.append(player);root.append(section);videos.push(section);
      attachPlaybackSpeedControls(player);
      try{await storage.bindPlayer(player,asset);}catch(error){if(current())section.append(node('p',error.message));}
    }
    await video(review.definition.video_asset_id,'Original video');
    if(!root.isConnected||storage.user?.id!==accountId)return;
    renderVideoTextContent(root,{videoNodes:videos,hasVideo:videos.length>0,textSection:description,
      nodes:review.definition.description,storage,notify:message=>description.append(node('p',message))});
    if(review.responses.text!=null)root.append(node('h3','Your submitted writing'),node('p',review.responses.text));
    await video(review.responses.video_asset_id,'Your submitted recording');
    if(!current())return;
    for(const question of review.definition.questions){
      const answer=review.responses.answers.find(a=>a.question_id===question.id);
      const section=node('section');section.append(node('h3',question.prompt));
      section.append(node('p',answer?(question.question_type==='multiple_choice'?question.options[Number(answer.answer)]:answer.answer):'No submitted answer'));
      if(Object.hasOwn(question,'correct_option'))section.append(node('p','Correct answer: '+question.options[question.correct_option]));
      if(answer&&Object.hasOwn(answer,'correct'))section.append(node('p',answer.correct===null?'Ungraded':answer.correct?'Correct':'Incorrect'));
      root.append(section);
    }
    if(review.written_feedback)root.append(node('h3','Published teacher feedback'),node('p',review.written_feedback.text));
    if(review.feedback){
      root.append(node('h3','Published teacher feedback'));
      await video(review.feedback.video_asset_id,'Feedback video');
      if(!current())return;
      for(const feedback of review.feedback.feedback||[]){
        root.append(node('p',`${feedback.start}s · ${feedback.note||''}`));
        for(const clip of feedback.clips||[])await video(clip.asset_id,clip.title||'Feedback clip');
      }
      for(const clip of [review.feedback.correction,review.feedback.whole_video_correction])if(clip)await video(clip.asset_id,clip.title||'Correction');
    }
  }catch(error){if(root.isConnected)root.textContent=error.message;}
}
