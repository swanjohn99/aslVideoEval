import {renderVideoTextContent} from './teaching-description.js';
import {attachPlaybackSpeedControls} from './playback-speed.js';
import {clearMediaPlayer,requestMediaPlayerPlay} from './media-session.js';
import {mountMediaAvailability} from './media-availability-ui.js';
import {installMediaFreshnessGate} from './media-freshness.js';

const node=(tag,text)=>{const item=document.createElement(tag);if(text!=null)item.textContent=text;return item;};
export function clearStudentAssignmentReview(root){root?.disposeAssignmentReview?.();}
// Historical review never mounts a recorder, attempt timer or quiz checkpoints.
// Do not cache review/answer keys in assignment-agnostic browser storage.
export async function mountStudentAssignmentReview(root,assignment,storage,payload=null){
  clearStudentAssignmentReview(root);
  const mountId=crypto.randomUUID();root.dataset.reviewMount=mountId;
  const accountId=storage.user.id,cleanups=[],players=[];
  const current=()=>root.isConnected&&storage.user?.id===accountId&&root.dataset.reviewMount===mountId;
  root.disposeAssignmentReview=()=>{if(root.dataset.reviewMount===mountId)delete root.dataset.reviewMount;for(const player of players){player.pause();clearMediaPlayer(player);}for(const cleanup of cleanups)cleanup();};
  root.textContent='Loading your assignment review…';
  try{
    const review=payload||await storage.request('/api/student/assignments/'+encodeURIComponent(assignment.id)+'/review');
    if(!current())return;
    root.replaceChildren();
    root.dataset.reviewIdentity=JSON.stringify([accountId,review.assignment_id,review.content_revision_id,review.bundle_id]);
    root.append(node('h2',review.definition.title),node('p',review.mode==='historical'?'Historical assignment review · read-only':'Accepted assignment · private edits are separate'));
    if(!review.bundle_id)root.append(node('p','Original material only. You have no accepted submission; corrections are not released.'));
    else if(!review.corrections_released)root.append(node('p','Your accepted responses are shown below. Corrections have not been released.'));
    const description=node('div');root.append(description);
    const videos=[];
    async function video(asset,label){
      if(!asset||!current())return;
      const section=node('section');section.append(node('h3',label));
      const player=node('video');player.controls=true;player.playsInline=true;player.preload='metadata';
      player.style.cssText='width:100%;max-height:55vh';section.append(player);root.append(section);videos.push(section);
      players.push(player);
      attachPlaybackSpeedControls(player);
      if(storage.authorizeMedia){const availability=mountMediaAvailability(section,asset,storage,player);cleanups.push(()=>availability.dispose());}
      const gate=installMediaFreshnessGate(player,{enabled:current,identity:()=>root.dataset.reviewIdentity,
        check:async()=>{
          try{
            await storage.request('/api/student/assignments/'+encodeURIComponent(assignment.id)+'/review');
            const permission=await storage.authorizeMedia(asset);
            if(!permission.allowed)throw Object.assign(new Error('Media access denied.'),{status:403});
            return {status:permission.download_available!==false||await storage.hasCachedMedia(asset)?'current':'pending'};
          }catch(error){
            if(!error.status&&await storage.offlineMediaReadiness(asset).catch(()=>null))return {status:'offline'};
            throw error;
          }
        },onPending:()=>section.append(node('p','Video bytes are unavailable. Text and timestamps remain.')),
        onError:error=>{if(!current())return;if([401,403,404].includes(error.status)){clearStudentAssignmentReview(root);root.textContent=error.message;}else section.append(node('p',error.message));}
      });cleanups.push(()=>gate.dispose());
      try{await storage.bindPlayer(player,asset);}catch(error){if(current())section.append(node('p',error.message));}
      if(!current()){player.pause();clearMediaPlayer(player);return;}
      return player;
    }
    const originalPlayer=await video(review.definition.video_asset_id,'Original video');
    if(!current())return;
    renderVideoTextContent(root,{videoNodes:videos,hasVideo:videos.length>0,textSection:description,
      nodes:review.definition.description,storage,notify:message=>description.append(node('p',message))});
    if(review.responses.text!=null)root.append(node('h3','Your submitted writing'),node('p',review.responses.text));
    const responsePlayer=await video(review.responses.video_asset_id,'Your submitted recording');
    if(!current())return;
    for(const question of review.definition.questions){
      const answer=review.responses.answers.find(a=>a.question_id===question.id);
      const section=node('section');section.append(node('h3',question.prompt));
      if(originalPlayer)section.append(seekButton(originalPlayer,question.at_seconds));
      section.append(node('p',answer?(question.question_type==='multiple_choice'?question.options[Number(answer.answer)]:answer.answer):'No submitted answer'));
      if(Object.hasOwn(question,'correct_option'))section.append(node('p','Correct answer: '+question.options[question.correct_option]));
      if(answer)section.append(node('p',Object.hasOwn(answer,'correct')?(answer.correct===null?'Ungraded subjective response':answer.correct?'Correct':'Incorrect'):question.question_type==='multiple_choice'?'Submitted · corrections not released':'Ungraded subjective response'));
      root.append(section);
    }
    if(review.written_feedback)root.append(node('h3','Published teacher feedback'),node('p',review.written_feedback.text));
    if(review.feedback){
      root.append(node('h3','Published teacher feedback'));
      await video(review.feedback.video_asset_id,'Feedback video');
      if(!current())return;
      for(const feedback of review.feedback.feedback||[]){
        if(!current())return;
        if(responsePlayer)root.append(seekButton(responsePlayer,feedback.start));
        root.append(node('p',feedback.note||''));
        for(const clip of feedback.clips||[])await video(clip.asset_id,clip.title||'Feedback clip');
      }
      for(const clip of [review.feedback.correction,review.feedback.whole_video_correction])if(clip)await video(clip.asset_id,clip.title||'Correction');
    }
    // Saved navigation is re-authorized on foreground/reconnect and Play.
    // A denial clears already-mounted online review, including corrections.
    if(!current())return;
    const renderedSnapshot=JSON.stringify(review);
    let lastVerifiedAt=Date.now(),pendingFreshReview=null,pauseHooked=false;
    const applyFreshReview=fresh=>{
      if(!current())return;
      if(players.some(p=>!p.paused)){
        pendingFreshReview=fresh;
        if(!pauseHooked){
          pauseHooked=true;
          const onStop=()=>{
            if(pendingFreshReview&&players.every(p=>p.paused)){
              const next=pendingFreshReview;pendingFreshReview=null;
              void mountStudentAssignmentReview(root,assignment,storage,next);
            }
          };
          for(const p of players){
            p.addEventListener('pause',onStop);
            p.addEventListener('ended',onStop);
          }
          cleanups.push(()=>{for(const p of players){p.removeEventListener('pause',onStop);p.removeEventListener('ended',onStop);}});
        }
        return;
      }
      void mountStudentAssignmentReview(root,assignment,storage,fresh);
    };
    const verify=async({force=false}={})=>{
      if(!current())return;
      const now=Date.now();
      if(!force&&now-lastVerifiedAt<5000)return;
      lastVerifiedAt=now;
      try{
        const fresh=await storage.request('/api/student/assignments/'+encodeURIComponent(assignment.id)+'/review');
        if(!current())return;
        if(fresh&&JSON.stringify(fresh)!==renderedSnapshot){
          applyFreshReview(fresh);
        }
      }
      catch(error){if(current()&&[401,403,404].includes(error.status)){clearStudentAssignmentReview(root);root.textContent=error.message;}}
    };
    const foreground=()=>{if(!document.hidden)void verify();};
    const reconnect=()=>{if(!document.hidden)void verify({force:true});};
    window.addEventListener('focus',foreground);window.addEventListener('online',reconnect);document.addEventListener('visibilitychange',foreground);
    cleanups.push(()=>{window.removeEventListener('focus',foreground);window.removeEventListener('online',reconnect);document.removeEventListener('visibilitychange',foreground);});
  }catch(error){if(current())root.textContent=error.message;}
}
function seekButton(player,seconds){
  const link=node('button','Seek to '+Number(seconds||0).toFixed(1)+'s');link.type='button';
  link.onclick=async()=>{try{const pending=requestMediaPlayerPlay(player);if(pending)await pending;player.currentTime=Math.max(0,Number(seconds)||0);}catch{}};return link;
}
