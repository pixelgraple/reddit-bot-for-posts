import './webextension.mjs';
import {isReviewDraft, openStore, waitingReplyIds} from './storage.mjs';
import {prepareReference,indexReference,generateReply} from './engine.mjs';
import {CHAT_MODEL} from './ollama.mjs';
import {installGpuControls} from './gpu-settings.mjs';
import {liveDraft} from './live-draft.mjs';
import {normalizeSettings,wordCount,clamp,isTechnicalPost} from './core.mjs';
import {scanFeed,previousComments,recentAuthoredComments,verifiedRedditUsername,RedditAccountError,send,openPost,readPost} from './browser.mjs';
import {COMMENT_STYLE_KEY,manualCommentFilter,learnCommentStyle,learnedStyleRules} from './comment-style.mjs';
import {subredditName,readCommunityContext,commentRulesText} from './community.mjs';
import {activeReference,LIBRARY_KEY} from './personas.mjs';
import {installProfileLibrary} from './profile-library.mjs';
import {makeReplyLengthFields,readReplyLengthFields} from './reply-length-fields.mjs';

const $=id=>document.getElementById(id), store=await openStore();
const sourceId=Number(new URL(location.href).searchParams.get('source'))||0;
let profile=await store.get('profile'), candidates=[], activeSub='', stopping=false, running=false, latestPost=null, editorDirty=false, editorTimer=null, questionTotal=0;
function notice(text,error=false){const el=$('notice'),wrap=$('notice-wrap');wrap.hidden=!text;el.textContent=text;el.classList.toggle('error',error);wrap.classList.toggle('error',error);wrap.setAttribute('role',error?'alert':'status');}
$('notice-dismiss').addEventListener('click',()=>notice(''));
function switchPanel(name){for(const b of document.querySelectorAll('[data-panel]')){const selected=b.dataset.panel===name;b.classList.toggle('active',selected);b.setAttribute('aria-current',selected?'page':'false');}for(const p of document.querySelectorAll('.panel'))p.classList.toggle('active',p.id==='panel-'+name);const labels={test:'Test a reply',reference:'Your reference',personas:'Profile library',batch:'Prepare a batch',history:'Review drafts'};$('page-name').textContent=labels[name]||'My Voice';if(name==='history')renderHistory().catch(error=>notice(error.message,true));}
for(const button of document.querySelectorAll('[data-panel]'))button.addEventListener('click',()=>switchPanel(button.dataset.panel));
for(const button of document.querySelectorAll('[data-go]'))button.addEventListener('click',()=>switchPanel(button.dataset.go));

const settings=normalizeSettings(await store.get('writingSettings')||{});
if(!settings.model)settings.model=CHAT_MODEL;
const browserLengthFields=makeReplyLengthFields('browser',settings.replyLength);
let browserLengthDirty=false;
$('browser-reply-range').append(browserLengthFields);
browserLengthFields.addEventListener('input',()=>{browserLengthDirty=true;});
function populateSettings(){for(const [id,key] of [['creativity','creativity'],['context-chars','contextChars'],['typo','typo'],['always','always'],['model','model']])$(id).value=settings[key];updateOutputs();}
function updateOutputs(){$('creativity-output').textContent=Number($('creativity').value).toFixed(2);$('context-output').textContent=Number($('context-chars').value).toLocaleString()+' characters';}
async function saveWritingSettings(selected) {
  const editedRange=!selected?.sheet && browserLengthDirty ? readReplyLengthFields(browserLengthFields) : null;
  const controls={creativity:$('creativity').value,contextChars:$('context-chars').value,typo:$('typo').value,always:$('always').value,model:$('model').value||CHAT_MODEL};
  const writing=await store.updateWritingSettings(saved=>{
    const result=normalizeSettings({...saved,...controls,...(editedRange?{replyLength:editedRange}:{})});
    Object.assign(saved,result);
    delete saved.targetWords;
    return result;
  });
  if(editedRange){
    const {min,max}=browserLengthFields.elements;
    browserLengthDirty=min.valueAsNumber!==editedRange.min || max.valueAsNumber!==editedRange.max;
    await libraryControls.publish();
  }
  return writing;
}
populateSettings();for(const id of ['creativity','context-chars'])$(id).addEventListener('input',updateOutputs);
$('save-settings').addEventListener('click',async()=>{
  try {await saveWritingSettings(source);notice('Writing settings saved on this computer.');}
  catch(error){notice(error.message,true);}
});

async function renderCommentStyle() {
  const style=await store.get(COMMENT_STYLE_KEY);
  $('clear-comment-style').hidden=!style;
  $('comment-style-status').textContent=style
    ? `Learned from ${style.count} ${style.count===1?'comment':'comments'} by u/${style.account}. Typical comment length: ${style.medianWords} words.`
    : 'No learned comment style yet.';
  const list=$('comment-style-traits');
  list.replaceChildren();
  for (const rule of learnedStyleRules(style)) {
    const item=document.createElement('li');
    item.textContent=rule;
    list.append(item);
  }
  list.hidden=!list.childElementCount;
}

async function changeCommentStyle(change) {
  const learn=$('learn-comment-style'), clear=$('clear-comment-style');
  learn.disabled=clear.disabled=true;
  notice('');
  try {
    await navigator.locks.request('my-voice-reddit-comment-style',{ifAvailable:true},async lock=>{
      if(!lock)throw new Error('Another My Voice tab is updating the learned style.');
      await change();
    });
  } catch(error) {
    await renderCommentStyle();
    notice(error.message,true);
  } finally {
    learn.disabled=clear.disabled=false;
  }
}

$('learn-comment-style').addEventListener('click',()=>changeCommentStyle(async()=>{
  $('comment-style-status').textContent='Checking the signed-in Reddit account…';
  const source=sourceId ? await browser.tabs.get(sourceId).catch(()=>null) : null;
  const redditSource=/^https:\/\/(?:www\.|old\.)?reddit\.com\//i.test(source?.url||'') ? sourceId : 0;
  const account=await verifiedRedditUsername('',redditSource);
  const [drafts,cleared]=await Promise.all([store.drafts(),store.get('lastReviewClear')]);
  const accept=manualCommentFilter([...drafts,...(Array.isArray(cleared)?cleared:[])],account);
  const comments=await recentAuthoredComments(account,accept,(_page,count)=>{
    $('comment-style-status').textContent=`Reading u/${account}’s recent history. ${count} eligible so far.`;
  });
  const current=manualCommentFilter(await store.drafts(),account);
  const style=learnCommentStyle(comments.filter(current),account);
  if(!style)throw new Error('Reddit returned no eligible comments from this signed-in account.');
  await verifiedRedditUsername(account,redditSource);
  await store.set(COMMENT_STYLE_KEY,style);
  await renderCommentStyle();
  notice('Reddit comment style saved on this computer.');
}));
$('clear-comment-style').addEventListener('click',()=>changeCommentStyle(async()=>{
  await store.set(COMMENT_STYLE_KEY,null);
  await renderCommentStyle();
  notice('Learned comment style removed.');
}));
await renderCommentStyle();

installGpuControls();
let source=null, importedFile=null, shownHash, manualRevision=0;
const indexRuns=new Map();
const profileForIndex=()=>source ? source.file : profile;
const [referenceText,editorDraft,editorBackup]=await Promise.all(['referenceText','editorDraft','editorBackup'].map(key=>store.get(key)));
if(typeof editorDraft?.text==='string' && (!profile||editorDraft.updated>=profile.imported))setEditor(editorDraft.text,true);
else if(referenceText && profile && referenceText.hash===profile.hash)setEditor(referenceText.text);
else setEditor('');
if(editorBackup?.text)$('restore-reference').hidden=false;
const libraryControls=await installProfileLibrary(store,(selected,file,defaultRange)=>{
  source=selected; importedFile=file;
  if(!browserLengthDirty){
    browserLengthFields.elements.min.value=defaultRange.min;
    browserLengthFields.elements.max.value=defaultRange.max;
  }
  $('browser-reply-range').hidden=Boolean(selected?.sheet);
  $('active-reply-range').hidden=!selected?.sheet;
  if(selected?.sheet){
    const range=selected.replyLength??defaultRange;
    $('active-range-summary').textContent=range.min+'–'+range.max+' words · '+selected.sheet.name;
  }
  showProfile();
  refreshSavedManual().catch(error=>notice(error.message,true));
});
$('edit-reply-range').addEventListener('click',()=>{
  switchPanel('personas');
  libraryControls.openPersonality();
});
async function refreshSavedManual(){
  const version=++manualRevision, next=await store.get('profile');
  if(version!==manualRevision || (next?.hash===profile?.hash && next?.imported===profile?.imported))return;
  profile=next;
  if(!editorDirty){
    const saved=await store.get('referenceText');
    if(version!==manualRevision)return;
    if(!editorDirty && saved?.hash===next?.hash)setEditor(saved?.text??'');
  }
  showProfile();
}
function showProfile(){
  const name=source?.sheet?.name || source?.file?.name;
  const badge=$('active-profile-link'), action=$('reference-teaser-action');
  badge.hidden=!source; badge.textContent=name||'';
  badge.dataset.go=source?.sheet?'personas':'reference';badge.title='Active reference';
  $('source-title').textContent=name || 'Your manual reference';
  $('source-status').textContent=source ? 'Manual reference paused. Your notes, answers and learned writing style are saved for when you switch back.' : 'Your notes, saved answers and learned writing style are available for new drafts.';
  $('manual-reference-fields').disabled=Boolean(source);
  $('edit-my-notes').disabled=Boolean(source);
  $('always').disabled=Boolean(source);
  $('always-hint').textContent=source?'Paused with your manual reference.':'Guides replies that use your manual reference.';
  $('use-manual-reference').hidden=!source;
  $('use-imported-reference').hidden=!importedFile || Boolean(source?.file);
  $('refresh-reference').hidden=!source?.file;
  $('reference-name').textContent=importedFile?.name || 'Import a reference file';
  $('reference-detail').textContent=importedFile ? importedFile.chars.toLocaleString()+' characters · '+importedFile.chunks.toLocaleString()+' searchable passages' : 'Choose a text or Markdown file to use for drafts.';
  $('pick-reference').textContent=importedFile?'Choose another file':'Import text file';
  $('imported-preview').hidden=!importedFile;
  if($('imported-preview').open)showImportedText().catch(error=>notice(error.message,true));
  $('reference-short').textContent=name || profile?.name || (questionTotal?questionTotal+' saved answers':'Optional reference');
  action.dataset.go=source?.sheet?'personas':'reference';
  action.textContent=source?.sheet?'Open profile library ↗':'Open your reference ↗';
  $('reference-teaser-description').textContent=source?.sheet?'This draft uses the choices saved for this fictional profile.':source?.file?'New drafts use the imported file. Your manual reference is paused.':'Your own notes and answers are available for new drafts.';
  if(!editorDirty || source)$('editor-status').textContent=savedEditorStatus();
  else $('editor-status').textContent='Local draft saved. Save and index it to use these edits.';
  const indexed=profileForIndex();
  if(shownHash!==indexed?.hash){
    shownHash=indexed?.hash;
    $('index-progress').value=0;
    $('index-label').textContent=indexed?'Checking indexed passages…':source?.sheet?'Profile ready':'No reference indexed yet';
    if(indexed)store.referenceChunks(indexed.hash).then(chunks=>{
      if(profileForIndex()?.hash===indexed.hash)progress(chunks.filter(c=>c.vector?.length).length,indexed.chunks);
    }).catch(error=>notice(error.message,true));
  }
  $('index-progress').hidden=!indexed;
  if(!indexed)$('index-label').textContent=source?.sheet?'Profile ready':'No reference indexed yet';
}
function progress(done,total){
  $('index-label').textContent='Indexed '+done.toLocaleString()+' of '+total.toLocaleString()+' passages';
  $('index-progress').max=Math.max(1,total);$('index-progress').value=done;
}
function indexProfile(current,onQueue){
  if(!current)return Promise.resolve([]);
  if(!indexRuns.has(current.hash)){
    const update=(done,total)=>{if(profileForIndex()?.hash===current.hash)progress(done,total);};
    const job=indexReference(store,current,update,onQueue).finally(()=>indexRuns.delete(current.hash));
    indexRuns.set(current.hash,job);
  }
  return indexRuns.get(current.hash);
}
async function showImportedText(){
  const preview=$('imported-preview'), content=$('imported-content');
  content.textContent='';
  if(!preview.open || !importedFile)return;
  const saved=await store.get('importedReferenceText');
  if(preview.open && saved?.hash===importedFile?.hash)content.textContent=saved.text;
}
$('imported-preview').addEventListener('toggle',()=>showImportedText().catch(error=>notice(error.message,true)));
for(const [id,useFile] of [['use-manual-reference',false],['use-imported-reference',true]]){
  $(id).addEventListener('click',()=>libraryControls.selectFile(useFile).catch(error=>notice(error.message,true)));
}
function editorCount(){$('reference-count').textContent=$('reference-editor').value.length.toLocaleString()+' characters';}
$('edit-my-notes').addEventListener('click',()=>$('reference-editor').focus());
function savedEditorStatus(){return source?'Your manual notes are paused and saved in this browser.':'Saved manual notes are available for personal replies.';}
function setEditor(text,dirty=false){$('reference-editor').value=text;editorDirty=dirty;editorCount();$('editor-status').textContent=dirty&&!source?'Unsaved changes are kept as a local draft. Save and index them to use them in replies.':savedEditorStatus();}
async function keepEditorDraft(){await store.set('editorDraft',{text:$('reference-editor').value,updated:Date.now()});}
async function flushEditor(){
  clearTimeout(editorTimer);editorTimer=null;
  if(editorDirty)await keepEditorDraft();
}
$('reference-editor').addEventListener('input',()=>{
  editorDirty=true;editorCount();$('editor-status').textContent='Saving your local draft…';
  clearTimeout(editorTimer);editorTimer=setTimeout(async()=>{
    try{await flushEditor();if(!source)$('editor-status').textContent='Local draft saved. Save and index it to use these changes in replies.';}
    catch(error){notice('Could not save the local draft: '+error.message,true);}
  },600);
});
$('reference-editor').addEventListener('blur',()=>{if(editorDirty && editorTimer)flushEditor().catch(error=>notice(error.message,true));});
async function ingest(file,handle=null,expectedHash=null){
  if(!file)return;
  if(file.size===0)throw Error('Choose a non-empty text file.');
  if(file.size>25*1024*1024)throw Error('Choose a reference file of 25 MB or less.');
  const text=await file.text();
  const next=await prepareReference(store,text,{name:file.name,modified:file.lastModified,size:file.size},importedFile);
  if(!await store.saveImportedReference(next,text,handle,expectedHash))return;
  await libraryControls.publish();
  notice('Imported file selected. Indexing its passages…');
  await indexProfile(next);
  if(source?.file?.hash===next.hash)notice('Your imported reference is indexed and ready.');
}
async function syncFile(current,interactive=false){
  const handle=await store.get('fileHandle');
  if(!handle){if(interactive)$('fallback-file').click();return;}
  let permission=await handle.queryPermission({mode:'read'});
  if(permission!=='granted' && interactive)permission=await handle.requestPermission({mode:'read'});
  if(permission!=='granted'){
    if(interactive)throw Error('Allow read access to check for file updates.');
    return;
  }
  const file=await handle.getFile();
  if(file.lastModified!==current.modified || file.size!==current.fileSize)await ingest(file,handle,current.hash);
  else if(interactive){await indexProfile(current);notice('Your imported reference is up to date.');}
}
$('pick-reference').addEventListener('click',async()=>{
  try{
    if(!window.showOpenFilePicker){$('fallback-file').click();return;}
    const [handle]=await window.showOpenFilePicker({multiple:false,types:[{description:'Text or Markdown',accept:{'text/plain':['.txt','.md'],'text/markdown':['.md']}}]});
    await ingest(await handle.getFile(),handle);
  }catch(error){if(error.name!=='AbortError')notice(error.message,true);}
});
$('fallback-file').addEventListener('change',async event=>{
  try{await ingest(event.target.files[0]);}catch(error){notice(error.message,true);}finally{event.target.value='';}
});
$('refresh-reference').addEventListener('click',async()=>{try{if(source?.file)await syncFile(source.file,true);}catch(error){notice(error.message,true);}});
$('save-reference').addEventListener('click',async()=>{
  const button=$('save-reference'),text=$('reference-editor').value,at=Date.now();
  if(source || button.disabled)return;
  button.disabled=true;
  try{
    clearTimeout(editorTimer);editorTimer=null;
    if(editorDirty)await keepEditorDraft();
    const next=await prepareReference(store,text,{name:'Manual reference'},profile);
    next.imported=at;
    await store.saveManualReference(next,text,at);
    profile=next;
    if($('reference-editor').value===text)setEditor(text);
    await libraryControls.publish();
    await indexProfile(next);
    if(!source)notice('Your manual reference is indexed and ready.');
  }catch(error){notice(error.message,true);}
  finally{button.disabled=false;}
});
$('export-reference').addEventListener('click',()=>{const text=$('reference-editor').value;if(!text.trim()){notice('There is no reference text to export.',true);return;}const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='this-is-me.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notice('A text backup was downloaded.');});
$('restore-reference').addEventListener('click',async()=>{const backup=await store.get('editorBackup');if(!backup?.text)return;setEditor(backup.text,true);await keepEditorDraft();notice('Earlier unsaved text restored in the editor. Save and index it when ready.');});
showProfile();

const questionInput=$('question-input'),answerInput=$('answer-input');
let editingQuestion=null,questionDraftTimer=null,questionDraftWrite=Promise.resolve();
function questionFormState(){return {question:questionInput.value,answer:answerInput.value,editingId:editingQuestion,updated:Date.now()};}
function setQuestionMode(){
  $('question-save').textContent=editingQuestion?'Save changes':'Add question & answer';
  $('question-cancel').hidden=!editingQuestion && !questionInput.value && !answerInput.value;
}
function saveQuestionDraft(){
  clearTimeout(questionDraftTimer);
  const draft=questionFormState();
  questionDraftWrite=questionDraftWrite.catch(()=>{}).then(()=>store.set('questionDraft',draft));
  return questionDraftWrite;
}
function scheduleQuestionDraft(){
  setQuestionMode();$('question-form-status').textContent='Saving your unfinished answer locally…';
  clearTimeout(questionDraftTimer);
  questionDraftTimer=setTimeout(()=>saveQuestionDraft().then(()=>{
    $('question-form-status').textContent='Unfinished question saved locally. Add it when it is ready.';
  }).catch(()=>{$('question-form-status').textContent='Could not save the unfinished question. Add it when ready.';}),600);
}
async function clearQuestionForm(){
  clearTimeout(questionDraftTimer);
  await questionDraftWrite.catch(()=>{});
  await store.set('questionDraft',null);
  editingQuestion=null;questionInput.value='';answerInput.value='';
  $('question-form-status').textContent='Your work is saved locally as you type. Add the question when it is ready.';
  setQuestionMode();
}
questionInput.addEventListener('input',scheduleQuestionDraft);
answerInput.addEventListener('input',scheduleQuestionDraft);
for(const field of [questionInput,answerInput])field.addEventListener('blur',()=>{
  if(questionDraftTimer)saveQuestionDraft().catch(()=>{});
});
async function renderQuestions(){
  const questions=await store.questions(),list=$('question-list');
  questionTotal=questions.length;showProfile();list.replaceChildren();
  $('question-count').textContent=`${questions.length} saved`;
  $('questions-export').disabled=!questions.length;
  if(!questions.length){const empty=document.createElement('p');empty.className='question-empty';empty.textContent='No questions saved yet. Add one above to help My Voice get to know you.';list.append(empty);return;}
  for(const item of questions){
    const card=document.createElement('article');card.className='question-item';
    const title=document.createElement('h4');title.textContent=item.question;
    const answer=document.createElement('p');answer.textContent=item.answer;
    const actions=document.createElement('div');actions.className='actions';
    const edit=document.createElement('button');edit.type='button';edit.textContent='Edit';
    edit.setAttribute('aria-label',`Edit question: ${item.question}`);
    edit.addEventListener('click',async()=>{
      if((questionInput.value||answerInput.value) && editingQuestion!==item.id && !confirm('Replace the unfinished question currently in the form?'))return;
      editingQuestion=item.id;questionInput.value=item.question;answerInput.value=item.answer;setQuestionMode();
      await saveQuestionDraft().catch(()=>{});questionInput.focus();
      $('question-form-status').textContent='Editing this saved question. Save changes when you are ready.';
    });
    const remove=document.createElement('button');remove.type='button';remove.textContent='Delete';
    remove.setAttribute('aria-label',`Delete question: ${item.question}`);
    remove.addEventListener('click',async()=>{
      if(!confirm('Delete this question and answer?'))return;
      try {
        await store.updateQuestions(items=>{const i=items.findIndex(q=>q.id===item.id);if(i<0)return false;items.splice(i,1);return true;});
        if(editingQuestion===item.id)await clearQuestionForm();
        await renderQuestions();notice('Question and answer deleted.');
      }catch(error){notice(error.message,true);}
    });
    actions.append(edit,remove);card.append(title,answer,actions);list.append(card);
  }
}
$('question-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const question=questionInput.value.trim(),answer=answerInput.value.trim();
  if(!question||!answer){notice('Enter both a question and your answer.',true);return;}
  const button=$('question-save');button.disabled=true;
  try {
    const id=editingQuestion||crypto.randomUUID();
    await store.updateQuestions(items=>{
      const i=items.findIndex(item=>item.id===id);
      if(editingQuestion && i<0)throw new Error('That question was removed in another window. Your answer is still in the form.');
      if(i<0)items.unshift({id,question,answer,updated:Date.now()});
      else {
        const previous=items[i],changed=previous.question!==question||previous.answer!==answer;
        items[i]={...previous,question,answer,updated:Date.now()};
        if(changed){delete items[i].vectors;delete items[i].vectorVersion;}
      }
      return true;
    });
    await clearQuestionForm();await renderQuestions();notice('Question and answer saved. My Voice will use them when relevant.');
  }catch(error){notice(error.message,true);}finally{button.disabled=false;}
});
$('question-cancel').addEventListener('click',async()=>{
  if((questionInput.value||answerInput.value) && !confirm('Clear the unfinished question and answer in the form?'))return;
  try{await clearQuestionForm();}catch(error){notice(error.message,true);}
});
$('questions-export').addEventListener('click',async()=>{
  try {
    const questions=await store.questions();
    if(!questions.length)throw new Error('There are no questions to export.');
    const data={format:'my-voice-questions',version:1,questions:questions.map(({question,answer})=>({question,answer}))};
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='my-voice-questions.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);notice('Questions backup downloaded.');
  }catch(error){notice(error.message,true);}
});
$('questions-import').addEventListener('click',()=>$('questions-file').click());
$('questions-file').addEventListener('change',async event=>{
  try {
    const file=event.target.files[0];if(!file)return;
    if(file.size>25*1024*1024)throw new Error('That questions backup is over 25 MB.');
    const data=JSON.parse(await file.text());
    if(data?.format!=='my-voice-questions'||data.version!==1||!Array.isArray(data.questions)||data.questions.length>2000)throw new Error('Choose a My Voice questions backup file.');
    const imported=data.questions.map(item=>{
      if(typeof item?.question!=='string'||typeof item?.answer!=='string')throw new Error('A question or answer in that backup is invalid.');
      const question=item.question.trim(),answer=item.answer.trim();
      if(!question||!answer||question.length>300||answer.length>12000)throw new Error('A question or answer in that backup is empty or too long.');
      return {question,answer};
    });
    let added=0;
    await store.updateQuestions(items=>{
      const seen=new Set(items.map(item=>item.question+'\u0000'+item.answer));
      for(const item of imported){
        const key=item.question+'\u0000'+item.answer;if(seen.has(key))continue;
        items.push({id:crypto.randomUUID(),...item,updated:Date.now()});seen.add(key);added++;
      }
      return added>0;
    });
    await renderQuestions();notice(added?`Imported ${added} ${added===1?'question':'questions'}.`:'Those questions are already saved.');
  }catch(error){notice(error instanceof SyntaxError?'That file is not a valid questions backup.':error.message,true);}
  finally{event.target.value='';}
});
const unfinishedQuestion=await store.get('questionDraft');
if(unfinishedQuestion && (unfinishedQuestion.question||unfinishedQuestion.answer)){
  questionInput.value=unfinishedQuestion.question||'';answerInput.value=unfinishedQuestion.answer||'';
  const saved=await store.questions();editingQuestion=saved.some(item=>item.id===unfinishedQuestion.editingId)?unfinishedQuestion.editingId:null;
  setQuestionMode();$('question-form-status').textContent='Your unfinished question was restored. Save it when you are ready.';
}
await renderQuestions();

function addCommunitySources(parent,subreddit,community,learnedCount) {
  if (subreddit && community) {
    const details=document.createElement('details'),summary=document.createElement('summary');
    const sources=[];
    if (community.about) sources.push('About');
    if (Array.isArray(community.rules)) sources.push(community.rules.length+' comment '+(community.rules.length===1?'rule':'rules'));
    summary.textContent='r/'+subreddit+(sources.length?' · '+sources.join(' and '):' · community information unavailable');
    const about=document.createElement('p'), rules=document.createElement('p');
    about.className=rules.className='passage';
    about.textContent=community.about || 'Reddit did not return an About description.';
    rules.textContent=Array.isArray(community.rules) ? commentRulesText(community.rules) || 'Reddit listed no rules for comments.' : 'Reddit did not return the comment rules.';
    details.append(summary,about,rules);
    parent.append(details);
  }
  if (learnedCount) {
    const label=document.createElement('p');
    label.className='small muted';
    label.textContent='Writing habits learned from '+learnedCount+' of your Reddit '+(learnedCount===1?'comment.':'comments.');
    parent.append(label);
  }
}

function showReferences(reference){
  const parent=$('used-notes');parent.replaceChildren();
  if(reference.persona){const label=document.createElement('p');label.textContent='Fictional profile · '+reference.persona;parent.append(label);}
  if(reference.mode==='full-memory'){
    const detail=document.createElement('p');
    detail.textContent=reference.sections[0].heading+' · '+reference.sections[0].summary;
    parent.append(detail);
    return;
  }
  if(reference.portraits?.length){const label=document.createElement('p');label.textContent='Personality passages · '+reference.portraits.join(' and ');parent.append(label);}
  if(reference.file){const label=document.createElement('p');label.textContent='Imported file · '+reference.file;parent.append(label);}
  addCommunitySources(parent,reference.subreddit,reference.community,reference.learnedCount);
  if(reference.threadStyleCount){const line=document.createElement('p');line.textContent='Writing rhythm from '+reference.threadStyleCount+' thread comment'+(reference.threadStyleCount===1?'':'s')+'.';parent.append(line);}
  if(reference.mode==='technical-advice'){
    const label=document.createElement('p');
    label.textContent=reference.persona?'This reply used the selected character’s writing style. Technical details came from the post.':'Technical advice uses the post and your writing settings.';
    parent.append(label);
    return;
  }
  if(reference.mode==='post-context'){
    parent.append('Drafted from the post and your writing settings. Add a few answers in Your reference to personalize replies.');
    return;
  }
  if(!reference.sections.length && !reference.learnedCount){parent.append(reference.persona?'The character’s voice was used. No background memories matched this post.':'No relevant passages were found.');return;}
  for(const section of reference.sections){const item=document.createElement('div');item.className='passage';const heading=document.createElement('strong');heading.textContent=section.heading;item.append(heading,document.createTextNode(section.text));parent.append(item);}
}
const communityReads = new Map();
function communityFor(subreddit) {
  const name=subredditName(subreddit);
  if (!name) return null;
  const key=name.toLowerCase();
  const cached=communityReads.get(key);
  if (cached?.until>Date.now()) return cached.data;
  const data=readCommunityContext(name);
  communityReads.set(key,{data,until:Date.now()+5*60*1000});
  return data;
}
async function generate(post,account='',report,preview=false){
  if(!String(post.title||post.body||'').trim())throw new Error('Enter a post or question first.');
  const [community,library]=await Promise.all([communityFor(post.subreddit),store.get(LIBRARY_KEY)]);
  let selected=activeReference(library);
  const groundedPost={...post,community};
  if(selected?.file && !isTechnicalPost(groundedPost)){
    await syncFile(selected.file);
    selected=activeReference(await store.get(LIBRARY_KEY));
  }
  const storedStyle=selected ? null : await store.get(COMMENT_STYLE_KEY);
  const expected=String(account).trim().replace(/^\/?u\//i,'').toLowerCase();
  const learnedStyle=storedStyle && (!expected || String(storedStyle.account).toLowerCase()===expected) ? storedStyle : null;
  const current=selected ? selected.file : profile;
  if(current && !isTechnicalPost(groundedPost))await indexRuns.get(current.hash);
  const writing=await saveWritingSettings(selected);
  const showIndex=(done,total)=>{if(current?.hash===profileForIndex()?.hash)progress(done,total);};
  return generateReply(store,groundedPost,writing,showIndex,learnedStyle,'',report,selected,preview);
}
async function testReply(){
  const button=$('test-generate'),card=$('result-card'),output=$('test-output'),count=$('word-count');
  if(button.disabled)return;
  const previous={hidden:card.hidden,text:output.value,count:count.textContent};
  let fullMemory=card.dataset.mode==='full-memory';
  button.disabled=true;$('regenerate').disabled=true;notice('');
  try {
    const input=$('test-subreddit').value.trim();
    const subreddit=subredditName(input);
    if(input && !subreddit)throw new Error('Enter the subreddit name, such as r/StableDiffusion.');
    latestPost={title:$('test-title').value.trim(),body:$('test-body').value.trim(),subreddit};
    if(!latestPost.title&&!latestPost.body)throw new Error('Enter a post or question first.');
    output.readOnly=true;$('copy-output').disabled=true;$('reply-context').hidden=true;
    card.hidden=false;card.setAttribute('aria-busy','true');$('reply-phase').textContent='LIVE DRAFT';
    const report=liveDraft(output,count,$('reply-stage'));
    card.scrollIntoView({block:'start'});
    const result=await generate(latestPost,'',report,true);
    output.value=result.reply;count.textContent=result.count+' words';
    fullMemory=result.reference.mode==='full-memory';
    card.dataset.mode=result.reference.mode;
    showReferences(result.reference);
    output.scrollTop=0;
  } catch(error){
    card.hidden=previous.hidden;output.value=previous.text;count.textContent=previous.count;
    notice(error.message,true);
  } finally{
    $('test-progress').textContent='';$('reply-phase').textContent=fullMemory?'FULL MEMORY':'READY TO REFINE';
    $('reply-stage').textContent=fullMemory?'Read directly from your selected fictional profile.':'Make any edits you like before copying.';
    $('regenerate').hidden=fullMemory;$('copy-output').textContent=fullMemory?'Copy memory':'Copy reply';
    card.setAttribute('aria-busy','false');output.readOnly=false;$('reply-context').hidden=false;
    button.disabled=false;$('regenerate').disabled=false;$('copy-output').disabled=false;
  }
}
$('test-generate').addEventListener('click',testReply);$('regenerate').addEventListener('click',testReply);
$('test-output').addEventListener('input',()=>$('word-count').textContent=wordCount($('test-output').value)+' words');
$('copy-output').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('test-output').value);notice('Copied to clipboard.');}catch{notice('Could not access the clipboard. Select and copy the text instead.',true);}});

const draftEdits=new Map(),draftTimers=new Map();
let approval=null;
function renderCandidates(){const list=$('candidate-list');list.replaceChildren();for(const p of candidates){const item=document.createElement('div');item.className='candidate';item.textContent=p.title;list.append(item);}}
async function describeSource(){
  if(!sourceId){$('source-label').value='Open the extension from Reddit';$('scan-posts').disabled=true;return;}
  try{
    const t=await browser.tabs.get(sourceId),url=t.url||'';
    $('source-label').value=url||t.title||'Selected tab';
    const singlePost=/\/r\/[a-z0-9_]{2,21}\/comments\/[a-z0-9]+(?:\/|$)/i.test(url);
    $('scan-posts').textContent=singlePost?'Use this post':'Find posts from that page';
    $('scan-status').textContent=singlePost?'This post will be used as one draft source.':'No posts selected.';
  }catch{$('source-label').value='Original tab closed; reopen the extension from Reddit.';}
}
describeSource();
if(sourceId)switchPanel('batch');else switchPanel('test');
$('scan-posts').addEventListener('click',async()=>{
  try {notice('');$('scan-posts').disabled=true;const limit=Math.round(clamp($('batch-limit').value,1,30,30));
    const result=await scanFeed(sourceId,limit,(n,total)=>$('scan-status').textContent=`Found ${n} of up to ${total} posts…`);
    activeSub=result.subreddit;candidates=result.posts;renderCandidates();$('scan-status').textContent=result.singlePost?`Using the current post in r/${activeSub}.`:`Found ${candidates.length} ${candidates.length===1?'post':'posts'} in r/${activeSub}, in the page’s current order.`;$('start-batch').disabled=!candidates.length;
    $('batch-status').textContent=candidates.length?`${candidates.length} ${candidates.length===1?'post':'posts'} ready for drafts.`:'Choose posts to begin.';
    if(!candidates.length)notice('No posts found. Open the subreddit listing and wait for posts to load.',true);
  } catch(error){notice(error.message,true);}finally{$('scan-posts').disabled=false;}
});
$('auto-post').addEventListener('change',()=>{const auto=$('auto-post').checked;$('auto-settings').hidden=!auto;if(auto)$('check-history').checked=true;$('check-history').disabled=auto;$('start-batch').textContent=auto?'Start automatic posting':'Create drafts';});
$('stop-batch').addEventListener('click',()=>{stopping=true;$('batch-status').textContent='Stopping after the current post…';});
async function postingCommand(type, data = {}) {
  const response = await browser.runtime.sendMessage({type:'posting:' + type, ...data});
  if (!response?.ok) throw new Error(response?.error || 'The posting queue did not respond. Refresh to check the schedule.');
  return response.result;
}

async function saveEditedReply(id,reply){
  const saved=await store.updateDraftReply(id,reply);
  if(!saved)throw new Error('This draft changed or is already being submitted. Refresh the review queue.');
  if(draftEdits.get(id)===reply)draftEdits.delete(id);
  return saved;
}

async function runBatch(){
  if(running||!candidates.length)return;
  const mode=$('auto-post').checked?'auto':'draft';
  let account = $('username').value.trim();
  running=true;stopping=false;$('start-batch').disabled=true;$('stop-batch').disabled=false;$('auto-post').disabled=true;notice('');
  let created=0,queued=0,locked=0,skipped=0;
  const live=$('batch-live'),preview=$('batch-live-output');
  live.hidden=true;
  try {
    if (mode === 'auto' || ($('check-history').checked && !account)) {
      $('batch-status').textContent = 'Checking the signed-in Reddit account…';
      account = await verifiedRedditUsername(account, sourceId);
    }
    if (mode === 'auto' && !window.confirm(`Schedule these replies as u/${account} in r/${activeSub}? The first reply waits 15–35 minutes. Each later reply waits another 15–35 minutes after Reddit confirms the previous one.`)) {
      $('batch-status').textContent = 'Automatic posting cancelled.';
      return;
    }
    let already=new Set();
    if(mode==='auto'||$('check-history').checked){
      const oldest=candidates.every(p=>p.createdUtc>0)?Math.min(...candidates.map(p=>p.createdUtc)):0;
      $('batch-status').textContent='Checking your previous comments…';
      already=await previousComments(account,oldest,(pages,count)=>$('batch-status').textContent=`Checked ${pages} history page(s), ${count} commented posts…`);
    }
    for(let i=0;i<candidates.length&&!stopping;i++){
      const candidate=candidates[i],id=activeSub.toLowerCase()+':'+candidate.id;
      const prior=await store.draft(id),retryable=prior&&['locked','failed'].includes(prior.status)&&!String(prior.reply||'').trim();
      if((prior&&!retryable)||already.has(candidate.id)){skipped++;$('batch-status').textContent=`Skipping a previously handled post (${i+1}/${candidates.length}).`;continue;}
      try {
        $('batch-status').textContent=`Reading post ${i+1} of ${candidates.length}…`;
        const post=await readPost(candidate.url,message=>$('batch-status').textContent=message);
        if(post.locked){await store.saveNewDraft({id,postId:candidate.id,subreddit:activeSub,url:candidate.url,title:candidate.title,status:'locked',updated:Date.now(),reply:''});locked++;await renderHistory();continue;}
        $('batch-status').textContent=`Writing reply ${i+1} of ${candidates.length}…`;
        const first=live.hidden;
        live.hidden=false;$('batch-live-title').textContent=post.title||candidate.title||'Current draft';
        const report=liveDraft(preview,$('batch-live-count'),$('batch-live-stage'));
        if(first&&$('panel-batch').classList.contains('active'))live.scrollIntoView({block:'nearest'});
        const result=await generate({...post,subreddit:post.subreddit||activeSub},account,report);
        preview.value=result.reply;$('batch-live-count').textContent=result.count+' words';
        $('batch-live-stage').textContent='Draft complete.';
        const draft={id,postId:candidate.id,subreddit:activeSub,url:post.url||candidate.url,title:post.title||candidate.title,body:post.body,createdUtc:post.createdUtc||candidate.createdUtc,reply:result.reply,generatedReply:result.reply,sections:result.reference.sections,community:result.reference.community,learnedCount:result.reference.learnedCount,status:'draft',updated:Date.now()};
        if(!await store.saveNewDraft(draft)){skipped++;continue;}
        created++;await renderHistory();
        if(mode==='auto'&&!stopping){
          await postingCommand('add',{id:draft.id,reply:draft.reply,account});
          queued++;already.add(candidate.id);await renderHistory();
        }
      } catch(error){$('batch-live-stage').textContent='Draft interrupted.';$('batch-status').textContent=`Stopped on ${candidate.title}: ${error.message}`;notice(error.message,true);stopping=true;}
    }
    await renderHistory();
    if(!stopping){
      const parts=[mode==='auto'?`${queued} ${queued===1?'reply':'replies'} queued`:`${created} drafts saved`];
      if(locked)parts.push(`${locked} locked or archived`);
      if(skipped)parts.push(`${skipped} already handled`);
      $('batch-status').textContent=`Finished. ${parts.join(' · ')}.`;
      notice(mode==='auto'&&queued?'Replies added to the posting queue.':created?'Drafts are ready for your review.':'No new drafts were created. Check the batch results.');
      if(created)switchPanel('history');
    }
  } catch(error){notice(error.message,true);$('batch-status').textContent='Batch stopped. See Review drafts for saved replies.';}finally{running=false;$('stop-batch').disabled=true;$('start-batch').disabled=!candidates.length;$('auto-post').disabled=false;}
}
$('start-batch').addEventListener('click',runBatch);

async function refreshApprovalAccount() {
  const review = approval;
  if (!review || review.submitting) return;
  review.account = '';
  $('approval-username').value = '';
  $('approval-username').placeholder = 'Checking Reddit…';
  $('approval-confirm').disabled = true;
  $('approval-refresh').disabled = true;
  $('approval-error').hidden = true;
  try {
    const account = await verifiedRedditUsername();
    if (approval !== review) return;
    review.account = account;
    $('approval-username').value = 'u/' + account;
    $('approval-confirm').disabled = false;
  } catch (error) {
    if (approval !== review) return;
    $('approval-username').placeholder = 'Account unverified';
    $('approval-error').textContent = error.message;
    $('approval-error').hidden = false;
  } finally {
    if (approval === review) $('approval-refresh').disabled = false;
  }
}

async function openApproval(draft, reply) {
  if (!reply) throw new Error('Write a reply before approving.');
  clearTimeout(draftTimers.get(draft.id));
  const saved = await saveEditedReply(draft.id, reply);
  if ($('approval-dialog').open) return;
  approval = {draft: saved, reply, account: '', submitting: false};
  $('approval-post-title').textContent = `r/${draft.subreddit}: ${draft.title}`;
  $('approval-preview').textContent = reply;
  $('approval-dialog').showModal();
  await refreshApprovalAccount();
}

let postingDeadline = 0, postingClock = null, historyVersion = 0;
let reviewCounts = {drafts:0, queue:0, active:false}, clearingReview = false;

function updateClearDialog() {
  for (const kind of ['drafts', 'queue']) {
    const checkbox = $('clear-' + kind);
    const count = reviewCounts[kind];
    checkbox.disabled = clearingReview || !count;
    if (!count) checkbox.checked = false;
    $('clear-' + kind + '-label').textContent = `${kind === 'drafts' ? 'Drafts' : 'Queued replies'} (${count})`;
  }
  $('clear-review-in-progress').hidden = !reviewCounts.active;
  $('clear-review-cancel').disabled = clearingReview;
  $('clear-review-confirm').disabled = clearingReview || !($('clear-drafts').checked || $('clear-queue').checked);
}

$('clear-review-items').addEventListener('click', async () => {
  if (running) { notice('Stop the current batch before clearing items.', true); return; }
  try {
    await renderHistory();
    if (!reviewCounts.drafts && !reviewCounts.queue) return;
    $('clear-drafts').checked = reviewCounts.drafts > 0;
    $('clear-queue').checked = reviewCounts.queue > 0;
    $('clear-review-error').hidden = true;
    updateClearDialog();
    $('clear-review-dialog').showModal();
  } catch (error) { notice(error.message, true); }
});
$('clear-drafts').addEventListener('change', updateClearDialog);
$('clear-queue').addEventListener('change', updateClearDialog);
$('clear-review-cancel').addEventListener('click', () => $('clear-review-dialog').close());
$('clear-review-dialog').addEventListener('cancel', event => {
  if (clearingReview) event.preventDefault();
});
$('clear-review-form').addEventListener('submit', async event => {
  event.preventDefault();
  const drafts = $('clear-drafts').checked, queue = $('clear-queue').checked;
  if (clearingReview || (!drafts && !queue)) return;
  const errorText = $('clear-review-error');
  clearingReview = true;
  errorText.hidden = true;
  updateClearDialog();
  try {
    const {draftCount, queueCount} = await postingCommand('clear-items', {drafts, queue});
    const cleared = [];
    if (draftCount) cleared.push(`${draftCount} ${draftCount === 1 ? 'draft' : 'drafts'}`);
    if (queueCount) cleared.push(`${queueCount} queued ${queueCount === 1 ? 'reply' : 'replies'}`);
    $('clear-review-dialog').close();
    await renderHistory();
    if (!$('restore-review-items').hidden) $('restore-review-items').focus();
    notice(cleared.length ? `Cleared ${cleared.join(' and ')}.` : 'The selected lists are already empty.');
  } catch (error) {
    if (!$('clear-review-dialog').open) notice(error.message, true);
    else { errorText.textContent = error.message; errorText.hidden = false; }
  } finally {
    clearingReview = false;
    updateClearDialog();
  }
});
$('restore-review-items').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const {restored, skipped} = await postingCommand('restore-cleared');
    await renderHistory();
    if (!$('clear-review-items').disabled) $('clear-review-items').focus();
    const summary = restored ? `Restored ${restored} ${restored === 1 ? 'item' : 'items'} to Review drafts.` : 'No items were restored.';
    notice(skipped ? `${summary} Kept ${skipped} newer ${skipped === 1 ? 'copy' : 'copies'}.` : summary);
  } catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});

function drawPostingClock() {
  const clock = $('posting-clock');
  clock.hidden = !postingDeadline;
  if (!postingDeadline) return;
  const seconds = Math.max(0, Math.ceil((postingDeadline - Date.now()) / 1000));
  const time = new Date(postingDeadline).toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'});
  clock.textContent = seconds ? `Scheduled for ${time} · ${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2,'0')}s remaining` :
    `Scheduled for ${time} · Due now`;
}
function renderPostingQueue(queue, drafts) {
  const count = queue.ids.length;
  const head = drafts.find(draft => draft.id === queue.ids[0]);
  const toggle = $('posting-toggle');
  toggle.hidden = !count && !queue.paused;
  toggle.dataset.command = queue.paused ? 'resume' : 'pause';
  toggle.textContent = queue.paused ? 'Resume queue' : queue.activeId ? 'Pause after this reply' : 'Pause queue';
  const size = count === 1 ? '1 reply' : `${count} replies`;
  $('posting-status').textContent = queue.paused ? `Queue paused · ${size}` : count ? `${size} in the posting queue` : 'No replies scheduled';
  $('posting-next').hidden = !head;
  $('posting-next').textContent = head ? `${queue.activeId ? 'Posting now' : 'Next'} · ${head.title} · u/${head.postingAccount}` : '';
  $('posting-reason').hidden = !queue.paused;
  $('posting-reason').textContent = queue.paused;
  postingDeadline = queue.nextAt || 0;
  drawPostingClock();
  if (postingDeadline && !postingClock) postingClock = setInterval(drawPostingClock, 1000);
  if (!postingDeadline && postingClock) { clearInterval(postingClock); postingClock = null; }
}
$('posting-toggle').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try { await postingCommand(button.dataset.command); await renderHistory(); }
  catch (error) { notice(error.message, true); }
  finally { button.disabled = false; }
});
browser.runtime.onMessage.addListener(message => {
  if (message?.type === 'posting:changed') renderHistory().catch(error => notice(error.message, true));
});

async function renderHistory(){
  const version = ++historyVersion;
  const {drafts, queue, lastClearCount} = await store.reviewState();
  if (version !== historyVersion) return;
  const positions = new Map(queue.ids.map((id, index) => [id, index + 1]));
  const afterQueue = queue.ids.length + 1;
  drafts.sort((a,b) => (positions.get(a.id) ?? afterQueue) - (positions.get(b.id) ?? afterQueue) || b.updated - a.updated);
  renderPostingQueue(queue, drafts);
  const list=$('draft-list');
  const pending=drafts.filter(d=>['draft','approved'].includes(d.status ?? 'draft')&&String(d.reply||'').trim()).length;
  for(const badge of document.querySelectorAll('.review-count')){badge.textContent=String(pending);badge.hidden=!pending;}
  $('review-summary').textContent=pending?`${pending} ${pending===1?'draft':'drafts'} waiting for review`:'No drafts waiting for review';
  reviewCounts = {
    drafts: drafts.filter(draft => draft.id !== queue.activeId && isReviewDraft(draft)).length,
    queue: waitingReplyIds(queue, drafts).size,
    active: Boolean(queue.activeId),
  };
  $('clear-review-items').disabled = !reviewCounts.drafts && !reviewCounts.queue;
  $('restore-review-items').hidden = !lastClearCount;
  if ($('clear-review-dialog').open) updateClearDialog();
  const storedIds = new Set(drafts.map(draft => draft.id));
  for (const [id, timer] of draftTimers) {
    if (storedIds.has(id)) continue;
    clearTimeout(timer);
    draftTimers.delete(id);
    draftEdits.delete(id);
  }
  // Keep a focused editor unless its draft was removed in another tab.
  const focused = document.activeElement;
  if (list.contains(focused) && storedIds.has(focused.dataset.draftId) && !focused.readOnly) return;
  list.replaceChildren();
  const history = $('posting-history'), historyList = $('posting-history-list');
  let needsChecking = 0;
  historyList.replaceChildren();
  for(const draft of drafts){
    const inHistory = draft.id !== queue.activeId && ['posted', 'uncertain', 'submitting'].includes(draft.status);
    const destination = inHistory ? historyList : list;
    if (inHistory && draft.status !== 'posted') needsChecking++;
    const box=document.createElement('article');box.className='draft';
    const state=document.createElement('span');state.className='draft-status'+(['locked','failed','uncertain','submitting'].includes(draft.status)?' problem':'');
    const states={draft:'READY TO REVIEW',approved:'READY TO REVIEW',queued:'QUEUED',preparing:'OPENING POST',posted:'POSTED',locked:'LOCKED OR ARCHIVED',failed:'NEEDS ATTENTION',uncertain:'CHECK REDDIT BEFORE RETRYING',submitting:'SUBMISSION IN PROGRESS',rejected:'SKIPPED'};
    const position=positions.get(draft.id);
    state.textContent=draft.status==='queued' && position ? `#${position} IN POSTING QUEUE · u/${draft.postingAccount}` : states[draft.status]||String(draft.status||'DRAFT').toUpperCase();
    const title=document.createElement('h3');title.textContent=draft.title||'Untitled post';
    const meta=document.createElement('div');meta.className='meta';meta.textContent=`r/${draft.subreddit} · ${new Date(draft.updated).toLocaleString()} · `;
    const link=document.createElement('a');link.href=draft.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='View original post ↗';meta.append(link);
    box.append(state,title,meta);
    if(draft.body){const details=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('div');summary.textContent='Read the original post';body.className='passage';body.textContent=draft.body;details.append(summary,body);box.append(details);}
    if(draft.status==='locked'&&!draft.reply){const explanation=document.createElement('p');explanation.className='hint';explanation.textContent='This post was marked locked. It will be checked again if you prepare it in a new batch.';box.append(explanation);list.append(box);continue;}
    const text=document.createElement('textarea');text.rows=5;text.dataset.draftId=draft.id;text.value=draftEdits.has(draft.id)?draftEdits.get(draft.id):(draft.reply||'');text.setAttribute('aria-label',`Reply to ${draft.title}`);
    const editable=['draft','approved','rejected'].includes(draft.status);text.readOnly=!editable;box.append(text);
    const buttons=document.createElement('div');buttons.className='actions';
    if(editable){
      const save=document.createElement('button');save.textContent='Save edits';save.addEventListener('click',async()=>{try{clearTimeout(draftTimers.get(draft.id));await saveEditedReply(draft.id,text.value);notice('Draft saved on this computer.');}catch(error){notice(error.message,true);}});
      text.addEventListener('input',()=>{draftEdits.set(draft.id,text.value);clearTimeout(draftTimers.get(draft.id));draftTimers.set(draft.id,setTimeout(()=>saveEditedReply(draft.id,text.value).catch(error=>notice(error.message,true)),900));});
      const copy=document.createElement('button');copy.textContent='Copy draft';copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(text.value);notice('Draft copied. You can paste it into Reddit yourself.');}catch{notice('Could not access the clipboard. Select and copy the draft text instead.',true);}});
      buttons.append(save,copy);
      if(draft.status!=='rejected'){
        const approve=document.createElement('button');approve.className='primary';approve.textContent='Review & approve';
        approve.addEventListener('click', () => openApproval(draft, text.value.trim()).catch(error => notice(error.message, true)));
        const open=document.createElement('button');open.textContent='Open in Reddit & fill';open.addEventListener('click',async()=>{try{const reply=text.value.trim();if(!reply)throw new Error('Write a reply first.');clearTimeout(draftTimers.get(draft.id));await saveEditedReply(draft.id,reply);const opened=await openPost(draft.url,true);if(opened.post.locked)throw new Error('Comments are locked on this post.');await send(opened.tab.id,'voice:fill',{text:reply,postId:draft.postId});notice('The draft is filled in Reddit. Review and submit it there if you want to share it.');}catch(error){notice(error.message,true);}});
        const skip=document.createElement('button');skip.textContent='Skip draft';skip.addEventListener('click',async()=>{try{clearTimeout(draftTimers.get(draft.id));await saveEditedReply(draft.id,text.value);await store.changeDraftStatus(draft.id,['draft','approved'],'rejected');await renderHistory();}catch(error){notice(error.message,true);}});
        buttons.prepend(approve);buttons.append(open,skip);
      }else{const restore=document.createElement('button');restore.textContent='Restore to review';restore.addEventListener('click',async()=>{await store.changeDraftStatus(draft.id,['rejected'],'draft');await renderHistory();});buttons.append(restore);}
    }
    if(draft.status==='queued'){
      const cancel=document.createElement('button');cancel.textContent='Remove from posting queue';
      cancel.addEventListener('click',async()=>{try{await postingCommand('cancel',{id:draft.id});await renderHistory();notice('Reply returned to review.');}catch(error){notice(error.message,true);}});
      buttons.append(cancel);
    }
    if(draft.postingError||draft.status==='uncertain'||(draft.status==='submitting'&&draft.id!==queue.activeId)){const warning=document.createElement('p');warning.className='warning';warning.textContent=draft.postingError||'A previous submission could not be confirmed. Check the original post and your Reddit comments before doing anything else.';box.append(warning);}
    if(draft.sections?.length){const details=document.createElement('details'),summary=document.createElement('summary');summary.textContent='See the notes used';details.append(summary);for(const section of draft.sections){const part=document.createElement('div');part.className='passage';const heading=document.createElement('strong');heading.textContent=section.heading;part.append(heading,document.createTextNode(section.text));details.append(part);}box.append(details);}
    addCommunitySources(box,draft.subreddit,draft.community,draft.learnedCount);
    box.append(buttons);destination.append(box);
  }
  history.hidden = !historyList.childElementCount;
  $('posting-history-title').textContent = `Posting history (${historyList.childElementCount})${needsChecking ? ` · ${needsChecking} to check on Reddit` : ''}`;
  if (!list.childElementCount) {
    const empty = document.createElement('div');
    empty.className = 'card';
    empty.textContent = 'No drafts or queued replies.';
    list.append(empty);
  }
}
$('approval-refresh').addEventListener('click', refreshApprovalAccount);
$('approval-confirm').addEventListener('click', async () => {
  const review = approval;
  if (!review?.account || review.submitting) return;
  const button = $('approval-confirm');
  review.submitting = true;
  button.disabled = $('approval-refresh').disabled = $('approval-cancel').disabled = true;
  $('approval-error').hidden = true;
  try {
    const account = await verifiedRedditUsername(review.account);
    await postingCommand('add', {id:review.draft.id, reply:review.reply, account});
    $('approval-dialog').close();
    notice('Reply approved. You can see its place in the posting queue below.');
  } catch (error) {
    if (error instanceof RedditAccountError) {
      review.account = '';
      $('approval-username').value = '';
      $('approval-username').placeholder = 'Check the account again';
    }
    $('approval-error').textContent = error.message;
    $('approval-error').hidden = false;
  } finally {
    review.submitting = false;
    button.disabled = !review.account;
    button.textContent = 'Approve & queue';
    $('approval-refresh').disabled = false;
    $('approval-cancel').disabled = false;
    await renderHistory();
  }
});
$('approval-dialog').addEventListener('cancel', event => {
  if (approval?.submitting) event.preventDefault();
});
$('approval-dialog').addEventListener('close', () => {
  if ($('approval-dialog').open) return;
  approval = null;
  $('approval-username').value = '';
  $('approval-confirm').disabled = true;
});
$('refresh-history').addEventListener('click',()=>renderHistory().catch(error=>notice(error.message,true)));
renderHistory().catch(error=>notice(error.message,true));
