import {attachPlaybackSpeedControls} from './playback-speed.js';
// Read-only mixed-media lesson stage. Text-only lessons never instantiate a video.
import {hasTeachingDescription,renderTeachingDescription} from './teaching-description.js';
import {adjacentUnitEntry} from './unit-lesson-sidebar.js';

export function mountUnitLesson(root,{lesson,entries,storage,onNavigate,onError}){
  root.replaceChildren();
  const make=(tag,className,text)=>{
    const node=document.createElement(tag);
    if(className)node.className=className;
    if(text!=null)node.textContent=text;
    return node;
  };
  const section=make('section','unit-lesson-stage unit-watch review-stage');
  const heading=make('header','stage-heading unit-lesson-heading');
  const titleBlock=make('div');
  titleBlock.append(
    make('span','eyebrow',lesson.course_name+' / '+lesson.unit_title),
    make('h1','',lesson.title||'Lesson')
  );
  const controls=make('div','stage-actions unit-lesson-navigation');
  for(const [direction,label,symbol] of [[-1,'Previous lesson','‹'],[1,'Next lesson','›']]){
    const neighbor=adjacentUnitEntry(entries,lesson.id,direction);
    const control=make('button','quiet small',symbol+' '+label);
    control.type='button';
    control.disabled=!neighbor;
    control.setAttribute('aria-label',label);
    control.onclick=()=>neighbor&&onNavigate(neighbor);
    controls.append(control);
  }
  heading.append(titleBlock,controls);
  section.append(heading);
  if(lesson.asset_id){
    const player=make('video','unit-lesson-player');
    player.controls=true;
    player.playsInline=true;
    player.preload='metadata';
    player.setAttribute('aria-label',lesson.title+' video');
    const error=make('p','unit-lesson-media-error');
    error.hidden=true;
    section.append(player,error);
    attachPlaybackSpeedControls(player);
    void storage.bindPlayer(player,lesson.asset_id,{
      automatic:true,
      onError:failure=>{
        if(!player.isConnected)return;
        error.hidden=false;
        error.textContent='Video no longer available.';
        onError?.(failure);
      }
    });
  }else if(lesson.pending_job_id){
    section.append(make('p','unit-lesson-pending','Video is synchronizing. The description remains available.'));
  }
  if(hasTeachingDescription(lesson.description)){
    const area=make('article','unit-lesson-rich-description');
    renderTeachingDescription(area,lesson.description,{storage,notify:onError});
    section.append(area);
  }
  root.append(section);
}
