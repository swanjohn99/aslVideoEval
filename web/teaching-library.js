import {addTagValues} from './collection-tag-model.js';
import {renderTagRow,positionTagPopover,tagFilterButton,configureFavoriteButton,createTagPicker,tagPickerElements,bindTagPicker,renderTagPickerControls} from './collection-tags.js';
import {createAssessmentEditor} from './classes-data/assessment-editor.js';
import {cloneHtmlTemplate} from './classes-data/views/controls.js';
import {defaultAssessment} from '../shared/classes-data/instructional-content.js';
import {rebaseMediaWorkspace} from './workspace-media-rebase.js';
import {libraryUrl} from './library-route.js';
import {attachPlaybackSpeedControls} from './playback-speed.js';
// Unit Lesson and Assignment Libraries share the durable media queue, never
// duplicate the underlying Blob, and keep only pending-upload metadata locally.
import {probeVideo} from './cloudflare-storage.js';
import {recordStudentSubmission} from './student-recorder.js';
import {createTeachingDescriptionEditor,hasTeachingDescription} from './teaching-description.js?v=20261123-rich-descriptions';
import {rankLibraryEntries,libraryDescriptionText,libraryTagCounts} from './shared-library-operations.js';
import {exportLibraryZip,preflightLibraryZip,previewLibraryZip,importLibraryZip} from './teaching-library-transfer.js';
import {confirmLibraryZipImport,selectLibraryImportEntries} from './library-import-duplicates.js';
import {openStudioTab} from './studio-tab.js';

const $ = id => document.getElementById(id);
function mountTeachingLibrary(host) {
  const template = host?.querySelector('#teaching-library-template');
  if (!template?.content?.firstElementChild) throw new Error('Shared library HTML template is missing.');
  const page = template.content.firstElementChild.cloneNode(true);
  page.append(createTagPicker('teaching-library'));
  host.append(page);
  return page;
}

const titleFor = type => ({unit:'Lesson Library',assignment:'Assignment Library',response:'Teacher Response Library'})[type];
const validType = type => !!titleFor(type);

export function libraryStudioEditUrl(entry){
  if(!entry?.id||!['unit','assignment'].includes(entry.library_type))return null;
  const query=new URLSearchParams({
    view:'teaching',
    library_entry:entry.id,
    library_type:entry.library_type,
    edit:'1',
    from:'library'
  });
  return '/studio?'+query.toString();
}

export function assessmentForLibraryEntry(item){
  if(item?.assessment?.type==='submission')return structuredClone(item.assessment);
  const legacy=item?.assignment;
  if(!legacy||typeof legacy!=='object')return defaultAssessment('submission');
  const video=legacy.video_response_required!==false,text=Boolean(legacy.text_response_required);
  const response_mode=video&&text?'both':text?'written':'video';
  const timed=legacy.extra_time_seconds!==null&&legacy.extra_time_seconds!==undefined;
  return {
    type:'submission',
    response_mode,
    continuous_recording:Boolean(legacy.continuous_recording_only)&&response_mode!=='written',
    timed_recording:timed&&response_mode!=='written',
    time_limit_seconds:timed&&response_mode!=='written'?Math.max(1,Number(legacy.extra_time_seconds)||1):null,
    max_attempts:Number.isInteger(legacy.max_attempts)&&legacy.max_attempts>=1?legacy.max_attempts:null
  };
}

export function createTeachingLibrary({request, storage, notify, onChoose, onOpen, onClose, pendingNamespace='teaching', canChoose=()=>true, readOnly=()=>false}) {
  const isReadOnly = () => typeof readOnly === 'function' ? Boolean(readOnly()) : Boolean(readOnly);
  const syncTransferButtons = () => {
    const importButton = /** @type {HTMLButtonElement} */ ($('teaching-library-import'));
    const exportButton = /** @type {HTMLButtonElement} */ ($('teaching-library-export'));
    const ro = isReadOnly();
    importButton.hidden = ro;
    importButton.disabled = saving || ro;
    exportButton.disabled = saving;
  };
  const librarySyncChannel = pendingNamespace === 'teaching' && typeof globalThis.BroadcastChannel === 'function'
    ? new globalThis.BroadcastChannel('clipresponse:teaching-library:sync')
    : null;
  librarySyncChannel?.unref?.();
  const notifyLibraryUpdated = (entryId, contentRevisionId = null) => {
    try { librarySyncChannel?.postMessage({type: 'library-updated', entryId, content_revision_id: contentRevisionId}); } catch {}
  };
  const legacyRequest=request;
  request=async(path,options={})=>{
    let metadataRequest=null;
    if(options.body&&['POST','PATCH'].includes(options.method)&&path.startsWith('/api/teaching-library')){
      const body=JSON.parse(options.body);
      let item=serverEntries.find(row=>path.endsWith('/'+encodeURIComponent(row.id)));
      if(options.method==='PATCH'&&Object.hasOwn(body,'title')&&!item){item=await legacyRequest(path);}

      if((body.library_type||item?.library_type)!=='response'&&Object.hasOwn(body,'title')){
        const {title,description,asset_id,assignment,assessment,comments,...metadata}=body;
        options={...options,body:JSON.stringify({...metadata,content_revision_id:item?.content_revision_id,
          content:{title,description:description??item?.description??[],asset_id:asset_id===undefined?(item?.asset_id??null):asset_id,assignment:assignment??item?.assignment,assessment:assessment??item?.assessment,comments:comments??item?.comments}})};
        if(item){const parsed=JSON.parse(options.body);delete parsed.tags;delete parsed.favorite;options.body=JSON.stringify(parsed);
          if(Object.hasOwn(body,'tags')||Object.hasOwn(body,'favorite'))metadataRequest={method:'PATCH',body:JSON.stringify({tags:body.tags,favorite:body.favorite})};}

      }
    }
    if(options.method==='PATCH'&&/^\/api\/teaching-library\/[^/]+$/.test(path)){
      const body=JSON.parse(options.body||'{}');
      if(body.content){
        const impact=await legacyRequest(path+'/edit-impact');
        if(impact.conflicts?.length){const affected=impact.assignments.filter(row=>impact.conflicts.includes(row.assignment_id)).map(row=>row.unit_title+' ('+row.class_name+')');throw new Error('Resolve pending assignment replacements in '+affected.join(', ')+' before saving this entry.');}
        if(impact.assignments?.length){
          if(options.skipImpactDialog)throw new Error('Review this Library change: students have started the assignment. Open the pending entry and save it to confirm a new version.');
          const confirmed=await confirmLibraryImpact(impact);
          if(!confirmed)throw new Error('Save canceled. Your changes are still here.');
          body.edit_impact_token=impact.token;
          options={...options,body:JSON.stringify(body)};
        }
      }
    }
    const result=await legacyRequest(path,options);
    if(metadataRequest)await legacyRequest(path,metadataRequest);
    if(['POST','PATCH','DELETE'].includes(options.method)&&path.startsWith('/api/teaching-library')){
      const match=/^\/api\/teaching-library\/([^/]+)$/.exec(path);
      const updatedId=result?.id||(match?decodeURIComponent(match[1]):null);
      if(updatedId)notifyLibraryUpdated(updatedId,result?.content_revision_id||null);
    }
    return result;
  };
  if (!$('teaching-library-page')) mountTeachingLibrary($('teaching-library-host'));
  let currentType = 'unit', choosing = false, serverEntries = [], pending = [];
  const studioAuthored = () => currentType === 'unit' || currentType === 'assignment';
  const impactDialog=cloneHtmlTemplate('library-impact-dialog-template');
  document.body.append(impactDialog);
  function confirmLibraryImpact(impact){
    impactDialog.querySelector('ul').replaceChildren(...impact.assignments.map(row=>{const li=document.createElement('li');li.textContent=row.assignment_title+' · '+row.unit_title+' · '+row.class_name;return li;}));
    return new Promise(resolve=>{impactDialog.returnValue='cancel';impactDialog.addEventListener('close',()=>resolve(impactDialog.returnValue==='confirm'),{once:true});impactDialog.showModal();});
  }
  let previewKey = null, selectedId = null, loadSequence = 0;
  let editorOpen = false, saving = false, favoritesOnly = false;
  const selectedTags=new Set();
  const togglingFavorites=new Set();
  let tagTarget=null,tagDraft=[],mediaTarget=null,renameDraft=null;
  const tagControls=tagPickerElements(document,'teaching-library');
  const tagPopover=()=>tagControls.pop;
  const newEditor = () => ({
    editorKey:crypto.randomUUID(),id:null,library_type:currentType,
    title:'',tags:[],description:[],favorite:false,asset_id:null,job_id:null,local_id:null,
    comments:[],assessment:defaultAssessment('submission'),
    assignment:{extra_time_seconds:null,max_attempts:1,continuous_recording_only:false,
      text_response_required:false,video_response_required:true,target:'',questions:[]}
  });
  let editor = newEditor();
  const snapshot = item => JSON.stringify([
    item.title||'', item.tags||[], item.description||[],
    item.asset_id||null, item.job_id||null, item.local_id||null,
    item.assessment||null, item.assignment||null
  ]);
  let baseline = snapshot(editor);
  const choiceDialog=cloneHtmlTemplate('library-choice-dialog-template');
  document.body.append(choiceDialog);
  let choiceEntry=null;
  choiceDialog.querySelector('[data-choice-cancel]').onclick=()=>choiceDialog.close();
  choiceDialog.addEventListener('close',()=>{choiceEntry=null;});
  choiceDialog.querySelector('form').onsubmit=event=>{event.preventDefault();const item=choiceEntry,mode=choiceDialog.querySelector('input[name="reuse"]:checked').value;choiceDialog.close();if(item&&close({selectingEntry:true}))onChoose({...item,reuse_mode:mode});};
  function openChoice(item){
    if(!item||!isSelectable(item)||!item.content_revision_id||item.job_id)return;
    choiceEntry=item;const assignment=currentType==='assignment',noun=assignment?'assignment':'lesson';
    choiceDialog.querySelector('[data-choice-title]').textContent='Add from '+(assignment?'Assignment':'Lesson')+' Library';
    choiceDialog.querySelector('[data-choice-entry]').textContent=item.title;
    choiceDialog.querySelector('[data-choice-question]').textContent='How would you like to add this '+noun+'?';
    choiceDialog.querySelector('[data-choice-copy]').textContent='Customize this '+noun+' without changing the original or other classes.';
    choiceDialog.querySelector('[data-choice-students]').hidden=!assignment;
    choiceDialog.querySelector('[data-choice-submit]').textContent='Add '+noun;
    choiceDialog.querySelector('input[value="link"]').checked=true;
    choiceDialog.showModal();
  }
  const assessmentHost=$('teaching-library-page').querySelector('.teaching-library-assessment-host');
  const studioCallout=$('teaching-library-page').querySelector('.classes-studio-callout');
  const studioCalloutBtn=studioCallout.querySelector('.classes-edit-in-studio');
  studioCalloutBtn.onclick=()=>void openEntryInStudio();
  let assessmentEditor=null,assessmentError='';
  function mountAssessmentEditor(){
    assessmentHost.replaceChildren();assessmentError='';assessmentEditor=null;
    if(currentType!=='assignment')return;
    assessmentEditor=createAssessmentEditor({assessment:editor.assessment},{
      onChange:()=>{
        try{editor.assessment=assessmentEditor.getValue();assessmentError='';}
        catch(err){assessmentError=err.message;}
        updateEditorState();
      }
    });
    assessmentHost.append(assessmentEditor.element);
  }
  async function openEntryInStudio(item=null){
    if(saving)return;
    const onStatus=(message,info)=>notify(message,Boolean(info?.isError));
    const targetAccountId=accountId||storage?.user?.id||null;
    if(item){
      const url=libraryStudioEditUrl(item);
      if(url&&confirmDiscard())await openStudioTab(url,{accountId:targetAccountId,onStatus});
      return;
    }
    let id=selectedId;
    if(!id||dirty()){
      id=await saveEntry({keepOpen:false});
      if(!id)return;
    }
    const url=libraryStudioEditUrl({id,library_type:currentType});
    if(url)await openStudioTab(url,{accountId:targetAccountId,onStatus});
  }

  const dirty = () => snapshot(editor)!==baseline;
  const mediaExists = item => !!(item.asset_id || item.job_id || item.local_id);
  const complete = item => !!String(item.title||'').trim() &&
    (studioAuthored() || mediaExists(item) || hasTeachingDescription(item.description));
  const duplicate = (title,exceptId=null) => entries().find(entry =>
    entry.library_type===currentType && entry.id!==exceptId &&
    normalizedTitle(entry.title)===normalizedTitle(title));
  const resetEditor = item => {
    editor=item ? {...item,editorKey:crypto.randomUUID(),
      tags:[...(item.tags||[])],description:structuredClone(item.description||[]),
      comments:structuredClone(item.comments||[]),
      assessment:assessmentForLibraryEntry(item),
      assignment:structuredClone(item.assignment||newEditor().assignment)} : newEditor();
    selectedId=item?.id||null;
    baseline=snapshot(editor);
    mountAssessmentEditor();
    /** @type {HTMLInputElement} */ ($('teaching-library-title')).value=editor.title||'';
    $('teaching-library-new-tag-input').value='';
    $('teaching-library-validation-error').hidden=true;
  };
  const confirmDiscard = () => !saving&&confirmEditorDiscard();
  const confirmEditorDiscard = () => {
    if(descriptionEditor.hasPending())return window.confirm('Discard unsaved changes?');
    descriptionEditor.flush();
    return !dirty() || window.confirm('Discard unsaved changes?');
  };
  const page = $('teaching-library-page');
  const hostDialog = () => page.closest('dialog');
  const isPresented = () => !page.hidden && (!hostDialog() || Boolean(hostDialog().open));
  const panel = $('teaching-library-preview-panel');
  const accountSlot=page.querySelector('.library-account-slot');
  let accountHome=null,accountHost=null,accountId=storage.user?.id;
  function moveAccount(){
    const host=$('account-menu-host');
    if(!host||accountSlot.contains(host))return;
    accountHost=host;
    accountHome=document.createComment('Library account home');
    host.before(accountHome);
    const menu=host.querySelector('details');if(menu)menu.open=false;
    accountSlot.append(host);
  }
  function restoreAccount(){
    if(!accountHost)return;
    const menu=accountHost.querySelector('details');if(menu)menu.open=false;
    if(accountHome?.parentNode)accountHome.replaceWith(accountHost);
    accountHome=null;accountHost=null;
  }
  function hidePresentation(){
    closeTagPicker();mediaTarget=null;renameDraft=null;
    page.hidden=true;previewKey=null;
    const video=$('teaching-library-preview');
    video.pause();video.removeAttribute('src');video.load();
    for(const menu of page.querySelectorAll('details[open]'))menu.open=false;
    restoreAccount();
  }
  // A host may forcibly hide the page (authentication failure) or close its
  // native dialog. Neither may leave the live account control inside it.
  new MutationObserver(()=>{
    if(page.hidden&&accountHost)hidePresentation();
  }).observe(page,{attributes:true,attributeFilter:['hidden']});
  page.closest('dialog')?.addEventListener('close',()=>{
    if(!page.closest('dialog')?.open&&!page.hidden)hidePresentation();
  });
  document.addEventListener('click',event=>{
    if(page.hidden)return;
    for(const menu of page.querySelectorAll('.library-extra-menu[open]'))
      if(!menu.contains(event.target))menu.open=false;
  });
  page.addEventListener('keydown',event=>{
    if(event.key!=='Escape')return;
    const menu=event.target.closest('.library-extra-menu[open]');
    if(menu){event.preventDefault();event.stopPropagation();menu.open=false;menu.querySelector('summary').focus();}
  });
  const recoveryPanel=page.querySelector('.teaching-library-pending');
  attachPlaybackSpeedControls($('teaching-library-preview'));
  const syncing = new Set();
  const storageKey = () => 'clipresponse-'+pendingNamespace+'-library-pending-v1:' + (storage.user?.id || '');
  const readPending = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey()) || '[]');
      return Array.isArray(saved) ? saved.filter(item => validType(item.library_type))
        .filter(item=>item.added!==false && String(item.title||'').trim() &&
          (item.job_id || item.asset_id || hasTeachingDescription(item.description)))
        .map(item=>({...item,added:true})) : [];
    } catch { return []; }
  };
  let pendingBaseline=[];
  const persist = () => {
    try {
      // Do not erase pending uploads added in another library/Classes tab.
      pending=rebaseMediaWorkspace({base:{library:pendingBaseline},local:{library:pending},
        remote:{library:readPending()},collections:['library']}).state.library;
      if (pending.length) localStorage.setItem(storageKey(), JSON.stringify(pending));
      else localStorage.removeItem(storageKey());
      pendingBaseline=structuredClone(pending);
    } catch (error) { console.warn('Could not retain pending library metadata:', error); }
  };
  const entries = () => [...pending, ...serverEntries.filter(item =>
    !pending.some(local => local.id === item.id))];
  const selectedEntry = () => entries().find(item => item.id === selectedId && item.library_type === currentType);
  const displayTitle = item => item.title || (item.recorded ? 'Untitled recording' : item.job_id ? 'Untitled upload' : 'Untitled entry');
  const normalizedTitle = value => String(value||'').trim().toLocaleLowerCase();
  const titleTaken = (title,type,excludedId) => entries().some(entry =>
    entry.id!==excludedId && entry.library_type===type &&
    normalizedTitle(entry.title)===normalizedTitle(title));
  const duplicateTitleError = () => 'An entry with this title already exists.';
  const showTitleError = message => {
    const error=$('teaching-library-validation-error');
    error.textContent=message;error.hidden=false;
    notify(message,true);
  };
  const updateEditorState = () => {
    const isStudio=studioAuthored();
    assessmentHost.hidden=currentType!=='assignment';
    assessmentEditor?.setDisabled(saving);
    studioCallout.hidden=!isStudio;
    const previewLayout=panel.querySelector('.teaching-library-preview-layout');
    if(previewLayout)previewLayout.hidden=isStudio;
    $('teaching-library-record').hidden=isStudio;
    $('teaching-library-upload').hidden=isStudio;
    const busySaving=saving || descriptionEditor.hasPending();
    const match=duplicate(editor.title,editor.id);
    const isValid=complete(editor) && editor.title.trim().length<=200 && (currentType!=='assignment'||!assessmentError);
    studioCalloutBtn.disabled=busySaving || !isValid || !!match;
    const hint=$('teaching-library-title-help');
    hint.hidden=!match;
    $('teaching-library-title-warning').textContent=match ? duplicateTitleError() : '';
    $('teaching-library-open-existing').hidden=!match;
    $('teaching-library-title').setAttribute('aria-invalid',String(!!match));
    $('teaching-library-title').disabled=saving;
    $('teaching-library-new-tag-input').disabled=saving;
    $('teaching-library-add-tag').disabled=saving;
    $('teaching-library-record').disabled=saving;
    $('teaching-library-upload').disabled=saving;
    $('teaching-library-clear').disabled=saving;
    $('teaching-library-delete').disabled=saving;
    $('teaching-library-description').contentEditable=String(!saving);
    for(const button of document.querySelectorAll('[data-teaching-format]'))button.disabled=saving;
    $('teaching-library-insert-image').disabled=saving;
    syncTransferButtons();
    $('teaching-library-save').disabled=busySaving || togglingFavorites.size>0 || (!dirty()&&!editor.needs_review) || !isValid || !!match;
    $('teaching-library-save').setAttribute('aria-busy',String(busySaving));
    $('teaching-library-rename').disabled=saving;
    $('teaching-library-edit').disabled=saving;
    $('teaching-library-new-entry').disabled=saving;
    $('teaching-library-collapse').disabled=saving;
    $('teaching-library-remove-video').hidden=!mediaExists(editor);
    $('teaching-library-remove-video').disabled=saving;

    updateSelectButton($('teaching-library-use'),selectedEntry(),{draft:true});
    renderContentIcons($('teaching-library-entry-type'),editor);
    $('teaching-library-title').size=Math.max(1,Math.min(200,Array.from(editor.title||'').length+1));
    $('teaching-library-editor-favorite').disabled=saving||togglingFavorites.has(selectedId);
    $('teaching-library-duplicate').disabled=saving;
    $('teaching-library-sync-status').textContent=editorSyncStatusText();

  };
  const editorSyncStatusText = () => {
    if(descriptionEditor.hasPending())return 'Preparing attachments…';
    if(dirty())return 'Unsaved changes';
    if(!selectedId)return 'New entry · Nothing saved';
    return editor.job_id ? 'Saved locally · Video syncing to R2' : 'Saved';
  };
  const saveOnServer = item => request('/api/teaching-library', {
    method: 'POST', body: JSON.stringify({
      id:item.id, library_type:item.library_type, asset_id:item.asset_id,
      title:item.title, tags:item.tags || [], description:item.description || [],favorite:!!item.favorite,
      comments:item.comments||[],
      ...(item.library_type==='assignment'?{assessment:item.assessment||assessmentForLibraryEntry(item)}:{})
    })
  });
  async function refresh() {
    const sequence = ++loadSequence;
    try {
      const result = await request('/api/teaching-library');
      if (sequence === loadSequence) {
        // The unsaved editor lives separately from server snapshots.
        serverEntries = result.entries || [];
        render();
      }
    } catch (error) { console.warn('Library refresh deferred:', error.message); }
  }
  if (librarySyncChannel) {
    librarySyncChannel.onmessage = event => {
      if (event?.data?.type === 'library-updated') void refresh();
    };
  }
  async function synchronize(entry) {
    if (!entry?.job_id || syncing.has(entry.id)) return;
    syncing.add(entry.id);
    let syncedAssetId=null;
    try {
      await storage.mediaSession?.ready;
      const result = await storage.mediaSession.awaitSynced(entry.job_id);
      const assetId = result?.asset_id || result?.asset?.id || result?.receipt?.asset_id;
      syncedAssetId=assetId;
      if (!assetId) throw new Error('The upload has not committed an asset.');
      const latest=pending.find(item=>item.id===entry.id && item.job_id===entry.job_id);
      if (!latest) return;
      const payload={title:latest.title,tags:latest.tags||[],description:latest.description||[],asset_id:assetId,favorite:!!latest.favorite,comments:latest.comments||[],...(latest.library_type==='assignment'?{assessment:latest.assessment||assessmentForLibraryEntry(latest)}:{})};
      const patch=body=>request('/api/teaching-library/'+encodeURIComponent(latest.id),{
        method:'PATCH',body:JSON.stringify(body),skipImpactDialog:true
      });
      if (latest.replace) {
        await patch(payload);
      } else {
        // Idempotent POST can return an existing ID if an earlier job
        // committed while a newer video was still uploading.
        await saveOnServer({...latest,asset_id:assetId});
      }
      const current=pending.find(item=>item.id===entry.id && item.job_id===entry.job_id);
      if(current) {
        const finalPayload={title:current.title,tags:current.tags||[],
          description:current.description||[],asset_id:assetId,favorite:!!current.favorite,comments:current.comments||[],...(current.library_type==='assignment'?{assessment:current.assessment||assessmentForLibraryEntry(current)}:{})};
        // Reconcile metadata saved while R2 was committing, and ensure the
        // latest asset wins even if POST was an idempotent retry.
        if(!latest.replace || JSON.stringify(finalPayload)!==JSON.stringify(payload))
          await patch(finalPayload);
        pending=pending.filter(item=>item.id!==current.id || item.job_id!==current.job_id);
        persist();
        if (selectedId===current.id && !dirty() && editor.job_id===current.job_id) {
          editor.asset_id=assetId;editor.job_id=null;editor.local_id=null;
          baseline=snapshot(editor);
          mountAssessmentEditor();
        }
      }
      await refresh();
    } catch (error) {
      console.warn('Teaching Library will retry video synchronization:',error.message);
      if(/Review this Library change/.test(error.message||'')&&syncedAssetId){
        const local=pending.find(item=>item.id===entry.id&&item.job_id===entry.job_id);
        if(local){local.asset_id=syncedAssetId;local.job_id=null;local.local_id=null;local.needs_review=true;persist();}
        notify(error.message,true);
      }
      if (/title already exists|unique constraint/i.test(error.message||''))
        showTitleError(duplicateTitleError()+' Choose a different title and press Save.');
    } finally {
      syncing.delete(entry.id);
      const latest=pending.find(item=>item.id===entry.id);
      if (latest && latest.job_id!==entry.job_id) void synchronize(latest);
      render();
    }
  }
  const resume = () => { for (const item of pending) void synchronize(item); };
  function renderContentIcons(host,item){
    const video=mediaExists(item),description=hasTeachingDescription(item.description);
    const label=video&&description?'Video and text':video?'Video only':description?'Text only':'No content yet';
    if(host.getAttribute('aria-label')===label)return;
    host.setAttribute('role','img');host.setAttribute('aria-label',label);host.title=label;
    host.innerHTML=(video?'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="15" height="14" rx="2"/><path d="m18 9 4-2v10l-4-2M9 9l5 3-5 3z"/></svg>':'')+
      (description?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h8"/></svg>':'');
    host.hidden=!video&&!description;
  }
  function focusRename(id){
    const row=[...$('teaching-library-rows').querySelectorAll('[data-entry-id]')].find(el=>el.dataset.entryId===id);
    row?.querySelector('.library-inline-rename input')?.focus({preventScroll:true});
  }
  function renderInlineRename(host,item){
    const form=document.createElement('form');form.className='library-inline-rename';
    const input=document.createElement('input');input.value=renameDraft.value;input.required=true;input.maxLength=200;input.setAttribute('aria-label','Entry name');
    const save=document.createElement('button');save.type='submit';save.className='primary';save.textContent='Save';
    const cancel=document.createElement('button');cancel.type='button';cancel.className='secondary';cancel.textContent='Cancel';
    const sync=()=>{save.disabled=saving||!input.value.trim()||input.value.trim()===item.title;input.disabled=saving;cancel.disabled=saving;};
    input.oninput=()=>{renameDraft.value=input.value;sync();};
    cancel.onclick=()=>{if(saving)return;if(input.value!==item.title&&!confirm('Discard the unsaved entry name?'))return;renameDraft=null;render();[...$('teaching-library-rows').querySelectorAll('[data-entry-id]')].find(el=>el.dataset.entryId===item.id)?.querySelector('.library-rename-trigger')?.focus({preventScroll:true});};
    form.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(saving)notify('Saving entry name… Please wait before closing.');else cancel.click();}};
    form.onsubmit=async event=>{
      event.preventDefault();if(saving||save.disabled)return;
      const title=input.value.trim(),target=rowTarget(item,false);
      if(duplicate(title,item.id)){notify(duplicateTitleError(),true);input.focus();return;}
      saving=true;sync();updateEditorState();notify('Saving entry name… Please wait before closing.');
      try{
        const local=pending.find(row=>row.id===item.id);
        if(local){local.title=title;persist();}
        else await request('/api/teaching-library/'+encodeURIComponent(item.id),{method:'PATCH',body:JSON.stringify({title})});
        if(targetEntry(target)){
          for(const row of serverEntries)if(row.id===item.id)row.title=title;
          renameDraft=null;notify('Entry name updated.');
          void refresh();
        }
      }catch(error){notify('Could not rename entry: '+error.message,true);}
      finally{saving=false;render();if(renameDraft?.id===item.id)focusRename(item.id);}
    };
    form.append(input,save,cancel);host.append(form);sync();
  }
  function scrollToEditor(){
    if(typeof requestAnimationFrame!=='function')return;
    requestAnimationFrame(()=>{
      if(!editorOpen||panel.hidden||page.hidden)return;
      panel.style.scrollMarginTop=((page.querySelector('.teaching-library-toolbar')?.offsetHeight||0)+12)+'px';
      panel.scrollIntoView?.({block:'start'});
    });
  }
  function copyTitle(title){
    const base=String(title||'').trim();
    let suffix='_copy', count=2;
    const candidate=()=>base.slice(0,200-suffix.length)+suffix;
    while(duplicate(candidate()))suffix='_copy_'+count++;
    return candidate();
  }
  function copyEntry(item){
    if(item)void preview(item,{copy:true});
  }
  function toggleEntry(item){
    if(editorOpen&&selectedId===item.id)clearEditor();else void preview(item);
  }
  const rowTemplate = (item,descriptionMatch=false) => {
    const row=document.createElement('article');row.className='teaching-library-item';row.dataset.entryId=item.id;
    const header=document.createElement('div');header.className='library-entry-header';
    const chevron=document.createElement('button');chevron.type='button';chevron.className='secondary library-chevron';chevron.textContent='›';
    chevron.setAttribute('aria-label','Expand '+displayTitle(item));chevron.setAttribute('aria-expanded','false');chevron.onclick=()=>toggleEntry(item);
    const titleArea=document.createElement('div');titleArea.className='library-entry-name';
    const titleLine=document.createElement('div');titleLine.className='library-title-line';
    const icons=document.createElement('span');icons.className='library-content-icons';renderContentIcons(icons,item);titleLine.append(icons);
    if(renameDraft?.id===item.id&&renameDraft.type===currentType)renderInlineRename(titleLine,item);
    else{
      const title=document.createElement('button');title.type='button';title.className='teaching-library-item-title';title.textContent=displayTitle(item);
      title.setAttribute('aria-expanded','false');title.onclick=()=>toggleEntry(item);
      const rename=document.createElement('button');rename.type='button';rename.className='library-rename-trigger';rename.textContent='✎';rename.disabled=saving;
      rename.setAttribute('aria-label','Rename '+displayTitle(item));rename.title='Rename entry';
      rename.onclick=()=>{if(saving)return;renameDraft={id:item.id,type:currentType,value:item.title||''};render();focusRename(item.id);};
      titleLine.append(title,rename);
    }
    titleArea.append(titleLine);
    const tagRow=document.createElement('div');tagRow.className='library-tag-row';renderRowTags(tagRow,item,false);titleArea.append(tagRow);
    if(descriptionMatch){
      const text=libraryDescriptionText(item.description),term=$('teaching-library-search').value.trim().toLocaleLowerCase(),index=text.toLocaleLowerCase().indexOf(term);
      if(index>=0){const start=Math.max(0,index-42),end=Math.min(text.length,index+term.length+55);
        const excerpt=document.createElement('small');excerpt.className='library-search-excerpt';excerpt.append((start?'…':'')+text.slice(start,index));
        const mark=document.createElement('mark');mark.textContent=text.slice(index,index+term.length);excerpt.append(mark,text.slice(index+term.length,end)+(end<text.length?'…':''));titleArea.append(excerpt);}
    }
    const favorite=configureFavoriteButton(document.createElement('button'),{favorite:item.favorite,disabled:saving||togglingFavorites.has(item.id),onToggle:()=>void toggleFavorite(item)});
    const extra=document.createElement('details');extra.className='library-extra-menu';const summary=document.createElement('summary');summary.textContent='Extra Options';
    const menu=document.createElement('div');menu.className='library-extra-items';
    const action=(label,run)=>{const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent=label;button.disabled=saving;button.onclick=()=>{extra.open=false;run();};menu.append(button);};
    action('Copy',()=>copyEntry(item));action('Delete',()=>void remove(item));
    const media=document.createElement('div');media.className='library-row-media';
    const select=document.createElement('button');select.type='button';select.className='primary library-select-entry';select.textContent='Select';
    updateSelectButton(select,item);
    const selectionTarget=rowTarget(item,false);
    select.onclick=()=>{const latest=targetEntry(selectionTarget);if(latest)choose(latest);};
    media.append(select);
    if(studioAuthored()){
      const studio=document.createElement('button');studio.type='button';studio.className='secondary classes-edit-in-studio';studio.textContent='Edit in Studio';studio.disabled=saving||!item.id;
      studio.setAttribute('aria-label','Edit '+displayTitle(item)+' in Studio');
      studio.onclick=()=>void openEntryInStudio(item);
      media.append(studio);
    }else{
      for(const [label,action] of [['Record video',startRowRecording],['Upload video',startRowUpload]]){
        const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent=label;button.disabled=saving;button.onclick=()=>action(item,false);media.append(button);
      }
    }
    const edit=document.createElement('button');edit.type='button';edit.className='secondary';edit.textContent='Edit';edit.disabled=saving;edit.setAttribute('aria-expanded','false');edit.onclick=()=>void preview(item);media.append(edit);
    extra.append(summary,menu);header.append(chevron,titleArea,media,favorite,extra);
    header.addEventListener('click',event=>{if(!event.target.closest('button,details,input,form,.library-tag-row,.library-row-media'))toggleEntry(item);});
    row.append(header);return row;
  };
  function render() {
    const renameFocused=document.activeElement?.closest('.library-inline-rename')&&renameDraft?.id;
    const term=$('teaching-library-search').value.trim().toLocaleLowerCase();
    const inLibrary=entries().filter(item=>item.library_type===currentType&&!item.job_id&&item.readiness!=='pending').sort((a,b)=>(b.updated_at||b.created_at||0)-(a.updated_at||a.created_at||0));
    const localPending=pending.filter(item=>item.library_type===currentType),pendingHost=recoveryPanel.lastElementChild;pendingHost.replaceChildren();
    for(const item of localPending){const row=document.createElement('div');row.className='teaching-library-pending-row';const title=document.createElement('span');title.textContent=(item.title||'Untitled entry')+' · '+(item.needs_review?'Review new version':syncing.has(item.id)?'Preparing video…':'Needs video sync');const open=document.createElement('button');open.type='button';open.className='secondary';open.textContent='Review';open.onclick=()=>void preview(item);const retry=document.createElement('button');retry.type='button';retry.className='secondary';retry.textContent=syncing.has(item.id)?'Working…':'Retry sync';retry.disabled=syncing.has(item.id);retry.hidden=!!item.needs_review;retry.onclick=()=>void synchronize(item);row.append(title,open,retry);pendingHost.append(row);}
    recoveryPanel.hidden=!localPending.length;
    const counts=libraryTagCounts(inLibrary),knownTags=new Set(counts.map(item=>item.tag.toLocaleLowerCase()));
    for(const tag of selectedTags)if(!knownTags.has(tag))selectedTags.delete(tag);
    const tagFilters=$('teaching-library-tag-filters'),focusedTag=document.activeElement?.dataset?.tag,favoriteFilter=$('teaching-library-favorites');
    for(const button of [...tagFilters.children])if(button!==favoriteFilter)button.remove();
    favoriteFilter.textContent='☆ Favorites '+inLibrary.filter(item=>item.favorite).length;favoriteFilter.setAttribute('aria-pressed',String(favoritesOnly));
    for(const {tag,count} of counts){
      const key=tag.toLocaleLowerCase();
      tagFilters.append(tagFilterButton({tag,count,key,selected:selectedTags.has(key),onToggle:()=>{if(selectedTags.has(key))selectedTags.delete(key);else selectedTags.add(key);render();}}));
    }
    if(focusedTag)tagFilters.querySelector('[data-tag="'+CSS.escape(focusedTag)+'"]')?.focus();
    const {titleMatches,descriptionMatches}=rankLibraryEntries(inLibrary,{query:term,searchTags:true,tags:[...selectedTags],favoritesOnly}),items=[...titleMatches,...descriptionMatches];
    const body=$('teaching-library-rows'),home=$('teaching-library-editor-home');
    // Keep the active editor mounted during list refreshes to preserve input and video state.
    if(!editorOpen){panel.hidden=true;if(panel.parentNode!==home)home.append(panel);}
    for(const node of [...body.children])if(node!==panel)node.remove();
    const nodes=[],matchingEditor=editorOpen&&selectedId&&items.some(item=>item.id===selectedId);
    panel.hidden=!editorOpen;panel.classList.toggle('teaching-library-item',!!selectedId&&editorOpen);panel.classList.toggle('is-selected',editorOpen);
    if(selectedId&&editorOpen)panel.dataset.entryId=selectedId;else delete panel.dataset.entryId;
    if(editorOpen&&!matchingEditor){
      if(selectedId){const hint=document.createElement('p');hint.className='library-result-heading';hint.textContent='Editing entry outside current filters';nodes.push(hint);}
      nodes.push(panel);
    }
    const addGroup=(label,group,descriptionMatch=false)=>{
      if(!group.length)return;
      if(term){const heading=document.createElement('h2');heading.className='library-result-heading';heading.textContent=label+' ('+group.length+')';nodes.push(heading);}
      for(const item of group)nodes.push(editorOpen&&item.id===selectedId?panel:rowTemplate(item,descriptionMatch));
    };
    addGroup('Title or tag matches',titleMatches);addGroup('Description matches',descriptionMatches,true);
    if(!items.length&&!editorOpen){const blank=document.createElement('p');blank.className='form-note library-empty';blank.textContent=term||favoritesOnly||selectedTags.size?'No matching entries.':'No saved entries yet. Select New entry to get started.';nodes.push(blank);}
    if(editorOpen){
      if(panel.parentNode!==body)body.append(panel);
      const index=nodes.indexOf(panel);for(const node of nodes.slice(0,index))body.insertBefore(node,panel);for(const node of nodes.slice(index+1))body.append(node);
    }else for(const node of nodes)body.append(node);
    $('teaching-library-count').textContent=items.length+(term||favoritesOnly||selectedTags.size?' matching':'')+' '+(items.length===1?'entry':'entries');
    $('teaching-library-clear-filters').hidden=!term&&!favoritesOnly&&!selectedTags.size;$('teaching-library-heading').textContent=titleFor(currentType);
    renderEditor();
    if(renameFocused)focusRename(renameFocused);
  }
  function renderEditor(){
    const hasVideo=mediaExists(editor);
    $('teaching-library-preview').hidden=!hasVideo;
    $('teaching-library-empty-preview').hidden=hasVideo;
    $('teaching-library-empty-preview').textContent='No video attached';
    descriptionEditor.select(editorOpen?editor.editorKey:null,editor.description||[]);
    $('teaching-library-title').disabled=false;
    $('teaching-library-new-tag-input').disabled=false;
    $('teaching-library-add-tag').disabled=false;
    $('teaching-library-delete').hidden=!selectedId;
    const star=$('teaching-library-editor-favorite');
    star.hidden=!selectedId;star.textContent=editor.favorite?'★':'☆';star.setAttribute('aria-label',editor.favorite?'Remove favorite':'Favorite entry');star.setAttribute('aria-pressed',String(!!editor.favorite));
    $('teaching-library-editor-extra').hidden=!selectedId;
    const title=$('teaching-library-title');
    if(document.activeElement!==title)title.value=editor.title||'';
    renderRowTags($('teaching-library-header-tags'),editor,true);
    updateEditorState();
  }
  async function toggleFavorite(item){
    if(saving||togglingFavorites.has(item.id))return;
    const favorite=!item.favorite;
    togglingFavorites.add(item.id);render();
    try{
      const local=pending.find(row=>row.id===item.id);
      if(local){local.favorite=favorite;persist();}
      else await request('/api/teaching-library/'+encodeURIComponent(item.id),{
        method:'PATCH',body:JSON.stringify({favorite})
      });
      for(const row of serverEntries)if(row.id===item.id)row.favorite=favorite;
      if(selectedId===item.id)editor.favorite=favorite;
    }catch(error){notify('Could not update favorite: '+error.message,true);}
    finally{togglingFavorites.delete(item.id);render();}
  }
  async function exportFolder(){
    if(saving)return;
    const type=currentType;
    // Capture saved entries before the picker; unsaved editor changes are excluded.
    const items=structuredClone(entries().filter(item=>item.library_type===type&&!item.job_id&&item.readiness!=='pending'));
    if(!items.length){notify('There are no saved entries to export.',true);return;}
    saving=true;updateEditorState();
    const status=$('teaching-library-transfer-status');
    try{
      const result=await exportLibraryZip(items,{
        libraryType:type,storage,
        onProgress:(index,total)=>{status.textContent='Exporting '+index+' of '+total+'…';}
      });
      status.textContent='Exported '+result.entries+' entries, '+result.videos+' videos, and '+result.attachments+' attachments.';
      notify(status.textContent);
    }catch(error){
      status.textContent=error.name==='AbortError'?'Export canceled.':'Export incomplete: '+error.message;
      if(error.name!=='AbortError')notify(status.textContent,true);
    } finally { saving = false; render(); }
  }
  async function importFolder(files){
    const file=files?.[0];
    if(saving||!file)return;
    if(isReadOnly()){notify('Import is unavailable in read-only mode.',true);return;}
    saving=true;updateEditorState();
    const type=currentType,status=$('teaching-library-transfer-status');
    let accepted=false;
    try{
      status.textContent='Reading library archive…';
      // Refresh before matching titles; a failed refresh must not silently use stale data.
      const preflight=await preflightLibraryZip(file,{libraryType:type});
      if(isReadOnly()||type!==currentType)throw Error('The destination library is no longer available.');
      if(!confirmEditorDiscard()){status.textContent='Import canceled.';return;}
      accepted=true;
      await refreshServerEntriesForImport();
      const localEntries=entries().filter(e=>e.library_type===type);
      const preview=await previewLibraryZip(file,{libraryType:type,preflight,existingEntries:localEntries,storage});
      if(!preview.entries.length){
        status.textContent='Nothing to import.';
        notify(status.textContent,true);return;
      }
      const decision=await confirmLibraryZipImport({heading:titleFor(type),preview,duplicates:preview.duplicates});
      if(!decision.confirmed){
        status.textContent='Import canceled.';return;
      }
      const {selectedIndices,skippedCount:preSkipped}=selectLibraryImportEntries(preview,decision);
      if(!selectedIndices.length){
        status.textContent='Imported 0 entries; '+preSkipped+' skipped; 0 failed.';
        notify(status.textContent);return;
      }
      const existingTitles=new Set(localEntries.map(e=>String(e.title||'').trim().toLocaleLowerCase()));
      const translated=await importLibraryZip(file,{
        libraryType:type,preflight,storage,selectedIndices,
        uploadVideo:async videoFile=>{
          const media=await probeVideo(videoFile);
          if(!(media.duration>0&&media.width>0&&media.height>0))throw new Error('Video has no usable media.');
          const saved=await storage.saveVideo(videoFile,{kind:'reference',filename:videoFile.name});
          return {asset_id:null,local_id:saved.id,job_id:saved.job_id};
        },
        onProgress:(index,total)=>{status.textContent='Importing '+index+' of '+total+'…';}
      });
      const result=await persistImportedEntries(translated.entries,type,existingTitles);
      const skipped=preSkipped+result.skipped;
      clearEditor({confirmChanges:false});
      status.textContent='Imported '+result.imported+' entries; '+skipped+' skipped; '+result.failures.length+' failed.'+
        (pending.some(item=>item.library_type===type)?' Videos are syncing.':'');
      notify(status.textContent+(result.failures.length?' '+result.failures.slice(0,3).join(' · '):''),!!result.failures.length);
    }catch(error){
      const msg='Import failed: '+error.message;
      status.textContent=msg;notify(msg,true);
    }finally{
      saving=false;
      if(accepted)render();else updateEditorState();
    }
  }
  async function refreshServerEntriesForImport(){
    if(globalThis.navigator?.onLine===false)return;
    try{
      const result=await request('/api/teaching-library');
      if(Array.isArray(result?.entries))serverEntries=result.entries;
    }catch{ /* Offline or transient refresh error: compare against current local entries. */ }
  }
  async function persistImportedEntries(records,type,existingTitles){
    let imported=0,skipped=0;
    const failures=[];
    for(const record of records){
      const title=String(record?.title||'').trim();
      const key=title.toLocaleLowerCase();
      if(!title||existingTitles.has(key)){skipped++;continue;}
      existingTitles.add(key);
      try{
        const item={...record,id:crypto.randomUUID(),title,library_type:type,added:true,created_at:Date.now(),updated_at:Date.now()};
        if(item.job_id){pending.push(item);persist();void synchronize(item);}
        else{await saveOnServer(item);serverEntries.push(item);}
        imported++;
      }catch(error){failures.push(title+': '+error.message);}
    }
    return {imported,skipped,failures};
  }
  function rowTarget(item,draft){
    return {id:item.id,key:draft?editor.editorKey:null,type:currentType,account:storage.user?.id};
  }
  function targetEntry(target){
    if(!target||page.hidden||target.type!==currentType||target.account!==storage.user?.id)return null;
    if(target.key)return editorOpen&&editor.editorKey===target.key?editor:null;
    return entries().find(item=>item.id===target.id&&item.library_type===target.type)||null;
  }
  function renderRowTags(host,item,draft){
    renderTagRow(host,item.tags,{disabled:saving,onEdit:anchor=>openTagPicker(item,draft,anchor)});
  }
  function closeTagPicker(){
    if(tagPopover()?.matches(':popover-open'))tagPopover().hidePopover();
    tagTarget=null;tagDraft=[];
  }
  function openTagPicker(item,draft,anchor){
    if(saving)return;
    closeTagPicker();tagTarget=rowTarget(item,draft);tagDraft=[...(item.tags||[])];
    $('teaching-library-new-tag-input').value='';
    $('teaching-library-tag-note').textContent=draft?'Tags are applied to this draft. Save the entry to keep them.':'';
    renderTagPicker();
    positionTagPopover(tagPopover(),anchor);
  }
  function renderTagPicker(){
    const entry=targetEntry(tagTarget);
    renderTagPickerControls(tagControls,{
      known:entries().filter(item=>item.library_type===currentType).flatMap(item=>item.tags||[]),
      draft:tagDraft,disabled:saving,changed:!!entry&&JSON.stringify(entry.tags||[])!==JSON.stringify(tagDraft),onChange:tags=>{tagDraft=tags;renderTagPicker();}
    });
  }
  function addTag(raw){
    if(saving||!tagTarget)return;
    try{tagDraft=addTagValues(tagDraft,raw);$('teaching-library-new-tag-input').value='';renderTagPicker();}
    catch(error){notify(error.message,true);}
  }
  async function saveRowTags(){
    const target=tagTarget,item=targetEntry(target),tags=[...tagDraft];
    if(saving||!item)return;
    if(target.key){editor.tags=tags;closeTagPicker();render();return;}
    saving=true;renderTagPicker();
    try{
      const local=pending.find(row=>row.id===item.id);
      if(local){local.tags=tags;persist();}
      else await request('/api/teaching-library/'+encodeURIComponent(item.id),{method:'PATCH',body:JSON.stringify({tags})});
      if(!targetEntry(target))return;
      for(const row of serverEntries)if(row.id===item.id)row.tags=tags;
      closeTagPicker();notify('Tags saved.');void refresh();
    }catch(error){notify('Could not save tags: '+error.message,true);}
    finally{saving=false;render();if(tagTarget)renderTagPicker();}
  }
  function startRowUpload(item,draft){
    if(saving)return;
    mediaTarget=rowTarget(item,draft);$('teaching-library-file').click();
  }
  function startRowRecording(item,draft){
    if(saving)return;
    const target=rowTarget(item,draft);
    void recordStudentSubmission({
      title:'Record a reusable '+(currentType==='unit'?'lesson':currentType==='response'?'teacher response':'assignment')+' video',
      onSubmit:file=>storeTargetFile(target,file,{recorded:true}),
      onError:error=>notify(error.message,true)
    });
  }
  async function storeTargetFile(target,file,{recorded=false}={}){
    const item=targetEntry(target);
    if(saving||!item)throw new Error('The selected library entry is no longer available.');
    saving=true;render();
    try{
      if(target.key){await storeFile(file,{recorded});return;}
      const saved=await cacheLibraryFile(file);
      const latest=targetEntry(target);
      if(!latest)throw new Error('The selected library entry changed before the video was stored.');
      const entry={...latest,asset_id:null,local_id:saved.id,job_id:saved.job_id,recorded,added:true,replace:serverEntries.some(row=>row.id===latest.id),updated_at:Date.now()};
      pending=pending.filter(row=>row.id!==entry.id);pending.push(entry);persist();
      notify('Video saved locally. It will sync to R2 in the background.');
      void synchronize(entry);
    } finally { saving = false; render(); }
  }
  function clearEditor({confirmChanges=true}={}) {
    if(confirmChanges&&!confirmDiscard())return false;
    closeTagPicker();
    const previousId=selectedId,wasOpen=editorOpen;
    editorOpen=false;
    resetEditor();
    previewKey=null;
    const video=$('teaching-library-preview');
    video.pause();video.removeAttribute('src');video.load();
    render();
    if(wasOpen&&!page.hidden){
      const row=[...$('teaching-library-rows').querySelectorAll('[data-entry-id]')].find(node=>node.dataset.entryId===previousId);
      const target=row?.querySelector('.library-chevron')||$('teaching-library-new-entry');
      target.focus({preventScroll:true});
    }
    return true;
  }
  function startNewEntry(){
    if(!clearEditor())return;
    renameDraft=null;editorOpen=true;render();scrollToEditor();$('teaching-library-title').focus({preventScroll:true});
  }
  function openExisting() {
    const match=duplicate(editor.title,editor.id);
    if(match)void preview(match);
  }
  function syncDescriptionForSave() {
    if(studioAuthored())return true;
    if(descriptionEditor.hasPending()||!descriptionEditor.flush()){
      showTitleError('Files are still being prepared. Finish preparation before saving.');
      return false;
    }
    try {editor.description=descriptionEditor.get();return true;}
    catch(error){showTitleError(error.message);return false;}
  }
  async function saveEntry({keepOpen=false}={}) {
    if(saving||togglingFavorites.size)return null;
    if(!syncDescriptionForSave())return null;
    editor.title=$('teaching-library-title').value.trim();
    if(!editorOpen)return null;
    const asNew=!selectedId;
    if(currentType==='assignment'&&assessmentEditor){
      try{editor.assessment=assessmentEditor.getValue();assessmentError='';}
      catch(error){assessmentError=error.message;showTitleError(error.message);return null;}
    }
    if(!editor.title || editor.title.length>200){
      showTitleError('Enter a title of at most 200 characters.');
      $('teaching-library-title').focus();return null;
    }
    if(!studioAuthored()&&!mediaExists(editor)&&!hasTeachingDescription(editor.description)){
      showTitleError('Add a video or a description before saving.');
      return null;
    }
    if(editor.tags.length>12||editor.tags.some(t=>!t.trim()||t.length>60)){
      showTitleError('Use up to 12 tags, each no longer than 60 characters.');
      return null;
    }
    const conflict=duplicate(editor.title,editor.id);
    if(conflict){
      showTitleError(duplicateTitleError());
      updateEditorState();
      $('teaching-library-title').focus();return null;
    }
    const id=asNew?crypto.randomUUID():editor.id;
    const storedOnServer=serverEntries.some(item=>item.id===id);
    const item={
      ...editor,id,library_type:currentType,
      title:editor.title,tags:[...editor.tags],
      description:structuredClone(editor.description),
      comments:structuredClone(editor.comments||[]),
      ...(currentType==='assignment'?{assessment:structuredClone(editor.assessment||assessmentForLibraryEntry(editor))}:{}),
      added:true,updated_at:Date.now(),
      created_at:(!asNew&&selectedEntry()?.created_at)||Date.now()
    };
    saving=true;updateEditorState();
    try {
      if(item.job_id) {
        const pendingEntry={
          ...item,asset_id:null,
          // Existing items are updated only when their replacement has committed.
          replace:storedOnServer
        };
        pending=pending.filter(row=>row.id!==id);
        pending.push(pendingEntry);
        persist();
        if(!keepOpen)clearEditor({confirmChanges:false});
        notify('Entry saved locally. Its video will sync to R2 in the background.');
        void synchronize(pendingEntry);
        return id;
      } else {
        if(storedOnServer && !asNew) {
          await request('/api/teaching-library/'+encodeURIComponent(id),{
            method:'PATCH',
            body:JSON.stringify({
              title:item.title,tags:item.tags,description:item.description,
              asset_id:item.asset_id||null,favorite:!!item.favorite,
              comments:item.comments||[],
              ...(currentType==='assignment'?{assessment:item.assessment}:{})
            })
          });
        } else {
          await saveOnServer(item);
        }
        pending=pending.filter(row=>row.id!==id);
        persist();
        await refresh();
        if(!keepOpen)clearEditor({confirmChanges:false});
        notify(asNew?'New entry saved to Library.':'Entry changes saved.');
        return id;
      }
    } catch(error){
      showTitleError(error.message);
      return null;
    } finally {
      saving=false;
      render();
    }
  }
  function close({navigate = true, selectingEntry = false} = {}) {
    const dialog = hostDialog();
    if(page.hidden && (!dialog || !dialog.open))return true;
    if(!confirmDiscard()) {
      // Browser Back has already changed the URL; restore the Library route.
      if(!navigate)history.pushState({clipresponseTeachingLibrary:currentType},'',libraryUrl(currentType));
      return false;
    }
    hidePresentation();
    onClose?.({navigate,selectingEntry});
    return true;
  }
  function isSelectable(item) {
    return !!(choosing&&item?.id&&(studioAuthored()||mediaExists(item)||hasTeachingDescription(item.description))&&canChoose(item));
  }
  function updateSelectButton(button,item,{draft=false}={}){
    // Visibility is independent of whether there is a receiving editor.
    // Never deliver a selection to a stale or nonexistent destination.
    button.hidden=false;
    button.textContent=choosing&&currentType!=='response'?'Add to class…':'Select';
    const reason=saving?'Wait for the current save to finish.'
      :!item?.id?'Save the entry before selecting it.'
      :!choosing?'Open the library from a lesson, assignment, or feedback editor to select an entry.'
      :draft&&(dirty()||descriptionEditor.hasPending())?'Save or discard your changes before selecting this entry.'
      :choosing&&currentType!=='response'&&(!item?.content_revision_id||item.job_id)?'Wait for the Library entry to finish saving.':!isSelectable(item)?'This entry cannot be used in the current editor.':'';
    button.disabled=!!reason;
    button.title=reason||'Select this entry';
  }
  function choose(item) {
    if(!saving&&isSelectable(item)){if(currentType==='response'){if(close({selectingEntry:true}))onChoose(item);}else openChoice(item);}
  }
  async function preview(item,{copy=false}={}) {
    if(saving)return false;
    if(!copy&&editorOpen&&selectedId===item.id){scrollToEditor();return true;}
    if(!confirmDiscard())return false;
    closeTagPicker();renameDraft=null;
    if(copy){
      const draft={...item,id:null,title:copyTitle(displayTitle(item))};
      resetEditor(draft);
      baseline=snapshot(newEditor());
    }else resetEditor(item);
    editorOpen=true;
    const video=$('teaching-library-preview'),key=editor.editorKey;previewKey=key;
    video.pause();video.removeAttribute('src');video.load();
    render();scrollToEditor();
    if(copy){
      const title=$('teaching-library-title');
      title.focus({preventScroll:true});title.select();
    }
    const source=editor.asset_id||editor.local_id;
    if(source)void storage.cachedPlaybackUrl(source).then(url=>{
      if(previewKey===key&&editor.editorKey===key&&editorOpen&&!page.hidden){video.src=url;video.load();}
    }).catch(error=>{if(previewKey===key&&editorOpen)notify('Video preview unavailable: '+error.message,true);});
    return true;
  }
  async function remove(item) {
    if(saving)return;
    if(!window.confirm('Delete this entry from '+titleFor(item.library_type)+
      '? Existing class attachments will remain usable.'))return;
    const onServer=serverEntries.some(row=>row.id===item.id);
    try {
      if(onServer)
        await request('/api/teaching-library/'+encodeURIComponent(item.id),{method:'DELETE'});
      pending=pending.filter(row=>row.id!==item.id);
      serverEntries=serverEntries.filter(row=>row.id!==item.id);
      persist();
      if(selectedId===item.id)clearEditor({confirmChanges:false});
      await refresh();
      notify('Entry deleted from Library.');
    }catch(error){notify('Could not delete entry: '+error.message,true);}
  }
  async function cacheLibraryFile(file){
    if(!file||!file.size||file.size>2*1024**3)
      throw new Error('Choose a video up to 2 GB.');
    const media=await probeVideo(file);
    if(!(media.duration>0&&media.width>0&&media.height>0))
      throw new Error('The video must contain usable media.');
    return storage.saveVideo(file,{kind:'reference',filename:file.name||'library-video.webm'});
  }
  async function storeFile(file,{recorded=false}={}) {
    const key=editor.editorKey;
    if(!editorOpen)return;
    const saved=await cacheLibraryFile(file);
    if(editor.editorKey!==key) {
      notify('Video was stored locally, but the editor changed before it finished. Record/upload again in the desired entry.',true);
      return;
    }
    editor.asset_id=null;
    editor.local_id=saved.id;
    editor.job_id=saved.job_id;
    editor.recorded=recorded;
    previewKey=editor.id||editor.editorKey;
    const video=$('teaching-library-preview');
    try {
      const url=await storage.cachedPlaybackUrl(saved.id);
      if(editor.editorKey===key&&!page.hidden){
        video.pause();video.src=url;video.load();
      }
    }catch(error){notify('Local video preview unavailable: '+error.message,true);}
    render();
    notify('Video attached to editor only. Press Save to add it to the Library.');
  }
  async function saveFromEditor({type,assetId,jobId,localId,title,description=[],assignment={}}) {
    if(!validType(type))throw new Error('Invalid teaching library.');
    if(!assetId&&!jobId&&!hasTeachingDescription(description))throw new Error('Add a video or a description before saving to the Library.');
    const cleanTitle=String(title||'').trim();
    if(!cleanTitle||cleanTitle.length>200)
      throw new Error('Enter a title of at most 200 characters.');
    if(titleTaken(cleanTitle,type,null))throw new Error(duplicateTitleError());
    const entry={
      id:crypto.randomUUID(),library_type:type,title:cleanTitle,
      tags:[],description,assignment:type==='assignment'?structuredClone(assignment):{},added:true,created_at:Date.now()
    };
    if(jobId){
      Object.assign(entry,{job_id:jobId,local_id:localId||null});
      pending.push(entry);persist();render();void synchronize(entry);
    }else{
      Object.assign(entry,{asset_id:assetId});
      await saveOnServer(entry);
      await refresh();
    }
    return entry;
  }
  function openInitial(initial,video){
    if(initial?.id){void preview(initial);return;}
    if(!initial)return;
    editorOpen=true;
    editor={...editor,...initial,id:null,library_type:currentType};
    /** @type {HTMLInputElement} */ ($('teaching-library-title')).value=editor.title||'';
    const source=editor.asset_id||editor.local_id,key=editor.editorKey;
    if(source)void storage.cachedPlaybackUrl(source).then(url=>{
      if(editor.editorKey===key&&editorOpen&&!page.hidden){video.src=url;video.load();}
    }).catch(error=>notify(error.message,true));
  }
  function resetOpenView(type,select,video){
    closeTagPicker();mediaTarget=null;currentType=type;choosing=!!select;
    favoritesOnly=false;
    selectedTags.clear();
    $('teaching-library-transfer-status').textContent='';
    const searchInput=/** @type {HTMLInputElement} */ ($('teaching-library-search'));
    searchInput.value='';
    const searchLabel=type==='response'?'Search responses and tags':'Search titles, descriptions and tags';
    searchInput.setAttribute('placeholder',searchLabel+'…');
    searchInput.setAttribute('aria-label',searchLabel);
    $('teaching-library-validation-error').hidden=true;
    editorOpen=false;
    resetEditor();
    previewKey=null;
    video.pause();video.removeAttribute('src');video.load();
    page.hidden=false;
    moveAccount();
  }
  function canProceedToOpen(type,select,initial){
    if(!validType(type))return 'abort';
    if(saving){notify('Wait for the current Library save to finish.',true);return 'abort';}
    const dialog=hostDialog();
    if(!page.hidden&&dialog&&!dialog.open)hidePresentation();
    const presented=isPresented();
    if(presented&&currentType===type&&choosing===!!select&&!initial)return 'already-open';
    if(presented&&!confirmDiscard())return 'abort';
    return 'open';
  }
  function open(type,{select=false,navigate=true,initial=null}={}) {
    const decision=canProceedToOpen(type,select,initial);
    if(decision!=='open')return decision==='already-open';
    const video=$('teaching-library-preview');
    resetOpenView(type,select,video);
    try {
      onOpen?.({type,selecting:choosing,navigate});
      const activeDialog=hostDialog();
      if(onOpen&&activeDialog&&!activeDialog.open)throw new Error('Could not open '+titleFor(type)+'.');
    } catch(error) {
      hidePresentation();
      throw error;
    }
    openInitial(initial,video);
    const closeLabel=type==='response'?'Back to Review':'Back to Classes';
    $('teaching-library-close').setAttribute('aria-label',closeLabel);
    $('teaching-library-close').title=closeLabel;
    render();
    if(initial&&!initial.id)scrollToEditor();
    void refresh();resume();
    return true;
  }
  const descriptionEditor=createTeachingDescriptionEditor({
    editor:$('teaching-library-description'),storage,
    imageInput:$('teaching-library-image-file'),
    toolbar:{formatButtons:document.querySelectorAll('[data-teaching-format]'),
      commandFor:button=>button.dataset.teachingFormat,imageButton:$('teaching-library-insert-image'),
      canEdit:()=>editorOpen&&!saving},
    notify,
    onPendingChange:isPending=>{
      if(!isPending&&$('teaching-library-validation-error').textContent.includes('still being prepared')){
        $('teaching-library-validation-error').hidden=true;
      }
      updateEditorState();
    },
    onChange:(id,description)=>{
      if(id!==editor.editorKey)return;
      editor.description=description;
      updateEditorState();
    }
  });
  // Enable Save immediately after typing; the description editor also
  // flushes after a debounce, but button readiness must not lag behind input.
  $('teaching-library-description').addEventListener('input',()=>{
    if(saving)return;
    if(descriptionEditor.hasPending()){updateEditorState();return;}
    try {
      editor.description=descriptionEditor.get();
      updateEditorState();
    }catch(error){
      showTitleError(error.message);
    }
  });
  $('teaching-library-save').addEventListener('click',()=>void saveEntry());
  $('teaching-library-rename').addEventListener('click',()=>{const title=$('teaching-library-title');title.focus({preventScroll:true});title.select();});
  $('teaching-library-edit').addEventListener('click',()=>{$('teaching-library-description').focus({preventScroll:true});});
  $('teaching-library-clear').addEventListener('click',()=>clearEditor());
  $('teaching-library-collapse').addEventListener('click',()=>clearEditor());
  $('teaching-library-new-entry').addEventListener('click',startNewEntry);
  $('teaching-library-duplicate').addEventListener('click',()=>{
    $('teaching-library-editor-extra').open=false;copyEntry(selectedEntry());
  });
  $('teaching-library-editor-favorite').addEventListener('click',()=>{const item=selectedEntry();if(item)void toggleFavorite(item);});
  $('teaching-library-remove-video').addEventListener('click',()=>{
    if(saving||!editorOpen)return;
    editor.asset_id=null;editor.job_id=null;editor.local_id=null;previewKey=null;
    const video=$('teaching-library-preview');video.pause();video.removeAttribute('src');video.load();render();
  });
  $('teaching-library-open-existing').addEventListener('click',openExisting);
  $('teaching-library-search').addEventListener('input',render);
  $('teaching-library-favorites').addEventListener('click',()=>{favoritesOnly=!favoritesOnly;render();});
  $('teaching-library-clear-filters').addEventListener('click',()=>{favoritesOnly=false;selectedTags.clear();$('teaching-library-search').value='';render();});
  $('teaching-library-export').addEventListener('click',event=>{event.currentTarget.closest('details').open=false;void exportFolder();});
  $('teaching-library-import').addEventListener('click',event=>{event.currentTarget.closest('details').open=false;if(!isReadOnly())$('teaching-library-import-files').click();});
  $('teaching-library-import-files').addEventListener('change',event=>{
    const files=[...event.target.files];event.target.value='';void importFolder(files);
  });
  $('teaching-library-title').addEventListener('keydown',event=>{
    if(event.key==='Enter')event.preventDefault();
  });
  $('teaching-library-title').addEventListener('input',event=>{
    editor.title=event.target.value;
    $('teaching-library-validation-error').hidden=true;
    updateEditorState();
  });
  $('teaching-library-delete').addEventListener('click',()=>{
    $('teaching-library-editor-extra').open=false;
    const item=selectedEntry();if(item)void remove(item);
  });
  bindTagPicker(tagControls,{onAdd:addTag,onCancel:closeTagPicker,onSave:()=>void saveRowTags()});
  $('teaching-library-use').addEventListener('click',()=>{
    const item=selectedEntry();if(item&&!dirty())choose(item);
  });
  $('teaching-library-upload').addEventListener('click',()=>startRowUpload(editor,true));
  $('teaching-library-file').addEventListener('change',event=>{
    const file=event.target.files?.[0],target=mediaTarget;event.target.value='';mediaTarget=null;
    if(file&&target)void storeTargetFile(target,file).catch(error=>notify(error.message,true));
  });
  $('teaching-library-record').addEventListener('click',()=>startRowRecording(editor,true));
  $('teaching-library-close').addEventListener('click',()=>close());
  window.addEventListener('online',resume);
  window.addEventListener('still-media-synced',resume);
  window.addEventListener('storage',event=>{
    if(event.key!==storageKey()||!storage.user?.id)return;
    pending=readPending();pendingBaseline=structuredClone(pending);
    render();resume();void refresh();
  });
  function setUser() {
    const nextId=storage.user?.id;
    if(accountId!==nextId){
      ++loadSequence;serverEntries=[];renameDraft=null;
      if(!page.hidden){hidePresentation();onClose?.({navigate:false,selectingEntry:false});}
      editorOpen=false;resetEditor();render();
      accountId=nextId;
    }
    pending=readPending();pendingBaseline=structuredClone(pending);resume();void refresh();
  }
  return {open,close,saveFromEditor,setUser,refresh,hasPendingWork:()=>Boolean(saving||(editorOpen&&(dirty()||descriptionEditor.hasPending())))};
}
