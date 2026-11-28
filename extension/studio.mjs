import {openStore} from './storage.mjs';
import {importReference,indexReference} from './engine.mjs';
import {health,CHAT_MODEL,EMBED_MODEL} from './ollama.mjs';
import {normalizeSettings,referenceSections} from './core.mjs';
import {recentAuthoredComments,verifiedRedditUsername} from './browser.mjs';
import {COMMENT_STYLE_KEY,manualCommentFilter,learnCommentStyle,learnedStyleRules} from './comment-style.mjs';

const $ = id => document.getElementById(id);
const store = await openStore();
const sourceId = Number(new URL(location.href).searchParams.get('source')) || 0;
let profile = await store.get('profile');
const editor = $('reference-editor');
const views = [...document.querySelectorAll('[data-view]')];
const readingPageSize = 18000;
let view = 'notes', editingNotes = false, sections = [], sectionIndex = 0, readingOffset = 0;
let updatingReference = false, editorDirty = false, editorTimer = null;
let fileHandle = await store.get('fileHandle');

function notice(text, error = false) {
  const message = $('notice-wrap');
  message.hidden = !text;
  message.classList.toggle('error', error);
  message.setAttribute('role', error ? 'alert' : 'status');
  $('notice').textContent = text;
}

$('notice-dismiss').addEventListener('click', () => notice(''));

const settings=normalizeSettings(await store.get('writingSettings')||{});
if(!settings.model)settings.model=CHAT_MODEL;
function populateSettings(){for(const [id,key] of [['target-words','targetWords'],['creativity','creativity'],['context-chars','contextChars'],['typo','typo'],['always','always'],['model','model']])$(id).value=settings[key];updateOutputs();}
function updateOutputs(){$('words-output').textContent=$('target-words').value+' words';$('creativity-output').textContent=Number($('creativity').value).toFixed(2);$('context-output').textContent=Number($('context-chars').value).toLocaleString()+' characters';}
function readSettings(){return normalizeSettings({targetWords:$('target-words').value,creativity:$('creativity').value,contextChars:$('context-chars').value,typo:$('typo').value,always:$('always').value,model:$('model').value.trim()||CHAT_MODEL});}
populateSettings();for(const id of ['target-words','creativity','context-chars'])$(id).addEventListener('input',updateOutputs);
$('save-settings').addEventListener('click', async () => {
  const value = readSettings();
  try {
    await store.set('writingSettings', value);
    Object.assign(settings, value);
    notice('Writing settings saved on this computer.');
    serviceStatus();
  } catch (error) {
    notice(error.message, true);
  }
});

async function renderCommentStyle() {
  const style=await store.get(COMMENT_STYLE_KEY);
  $('clear-comment-style').hidden=!style;
  $('comment-style-status').textContent=style
    ? `Learned from ${style.count} ${style.count===1?'comment':'comments'} by u/${style.account}. Typical length is ${style.medianWords} words.`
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
      if(!lock)throw new Error('Another Reddit Bot for Posts tab is updating the learned style.');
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
  const source=sourceId ? await chrome.tabs.get(sourceId).catch(()=>null) : null;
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

async function serviceStatus(){
  const status=$('service-status');
  try {
    const names=(await health()).map(model=>model.name);
    const hasModel = model => names.includes(model) || names.includes(model + ':latest');
    const hasChat = hasModel(settings.model);
    const hasIndex = hasModel(EMBED_MODEL);
    status.textContent=hasChat?'Local AI ready':'Writing model missing';
    status.title=hasIndex?'':`Install ${EMBED_MODEL} to use your optional reference.`;
    status.classList.toggle('error',!hasChat);
  } catch {
    status.textContent='Local AI is unavailable';
    status.classList.add('error');
  }
}
serviceStatus();

function updateOutlineVisibility() {
  $('reading-navigation').hidden = view !== 'notes' || editingNotes || sections.length < 2;
}

function showView() {
  const requested = location.hash.slice(1);
  view = views.some(button => button.dataset.view === requested) ? requested : 'notes';
  for (const button of views) {
    const active = button.dataset.view === view;
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
    $(`view-${button.dataset.view}`).hidden = !active;
  }
  updateOutlineVisibility();
}

for (const button of views) {
  button.addEventListener('click', () => {
    history.replaceState(null, '', '#' + button.dataset.view);
    showView();
    window.scrollTo(0, 0);
  });
}
window.addEventListener('hashchange', showView);

function readMore(focus = false) {
  const text = sections[sectionIndex]?.text || '';
  let end = Math.min(text.length, readingOffset + readingPageSize);
  if (end < text.length) {
    const boundary = text.lastIndexOf('\n\n', end);
    if (boundary > readingOffset + readingPageSize / 2) end = boundary;
  }
  const content = $('reference-text');
  const paragraphs = text.slice(readingOffset, end).trim().split(/\n\s*\n/);
  let first;
  for (const paragraph of paragraphs) {
    if (!paragraph) continue;
    const lines = paragraph.split('\n');
    const bullet = /^\s*[-*+]\s+/;
    const isList = lines.every(line => bullet.test(line));
    const block = document.createElement(isList ? 'ul' : 'p');
    if (isList) {
      for (const line of lines) {
        const item = document.createElement('li');
        item.textContent = line.replace(bullet, '');
        block.append(item);
      }
    } else block.textContent = paragraph;
    content.append(block);
    first ||= block;
  }
  readingOffset = end;
  $('read-more').hidden = readingOffset >= text.length;
  if (focus && first) {
    first.tabIndex = -1;
    first.focus();
  }
}

function selectSection(index) {
  const section = sections[index];
  sectionIndex = index;
  readingOffset = 0;
  const outline = $('reference-outline');
  outline.querySelector('[aria-current]')?.removeAttribute('aria-current');
  outline.children[index]?.setAttribute('aria-current', 'location');
  $('reading-title').textContent = section?.heading || (editorDirty ? 'No text in your edits' : 'Start with a few notes');
  $('reference-text').replaceChildren();
  $('add-reference-notes').hidden = !!section;
  if (section) readMore();
  else {
    const prompt = document.createElement('p');
    prompt.textContent = editorDirty
      ? 'Open the editor to continue working on your notes.'
      : 'Add a few lines about how you write, or import a text or Markdown file. Use headings to give longer notes an outline.';
    $('reference-text').append(prompt);
    $('read-more').hidden = true;
  }
}

function refreshReader() {
  const lastHeading = sections[sectionIndex]?.heading;
  sections = referenceSections(editor.value);
  const outline = $('reference-outline');
  outline.replaceChildren();
  if (sections.length > 1) {
    const fragment = document.createDocumentFragment();
    sections.forEach(({heading}, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = heading;
      button.title = heading;
      button.addEventListener('click', () => selectSection(index));
      fragment.append(button);
    });
    outline.append(fragment);
  }
  selectSection(Math.max(0, sections.findIndex(section => section.heading === lastHeading)));
  updateOutlineVisibility();
}

function setReadingMode(edit) {
  editingNotes = edit;
  $('reference-reader').hidden = edit;
  $('reference-edit').hidden = !edit;
  $('read-reference').setAttribute('aria-pressed', String(!edit));
  $('edit-reference').setAttribute('aria-pressed', String(edit));
  if (edit) editor.focus();
  else refreshReader();
  updateOutlineVisibility();
}

$('read-reference').addEventListener('click', () => { if (editingNotes) setReadingMode(false); });
$('edit-reference').addEventListener('click', () => setReadingMode(true));
$('add-reference-notes').addEventListener('click', () => setReadingMode(true));
$('read-more').addEventListener('click', () => readMore(true));

function showProfile() {
  $('reference-name').textContent = profile?.name || 'Reference notes';
  $('reference-detail').textContent = profile
    ? 'Saved in this browser'
    : 'Text and Markdown files';
  $('refresh-reference').hidden = !fileHandle;
}

function progress(done, total) {
  const bar = $('index-progress');
  bar.max = Math.max(1, total);
  bar.value = done;
  bar.hidden = done === total;
  $('resume-index').hidden = done === total;
  $('index-label').textContent = done === total
    ? `${total.toLocaleString()} indexed ${total === 1 ? 'passage' : 'passages'}`
    : `${done.toLocaleString()} of ${total.toLocaleString()} passages indexed`;
}

function updateEditorStatus() {
  const text = editor.value;
  $('reference-count').textContent = `${text.length.toLocaleString()} characters${editorDirty ? ' · Unsaved edits' : ''}`;
  $('export-reference').disabled = !text.trim();
  $('save-reference').disabled = updatingReference || !editorDirty || !text.trim();
}

function setEditor(text, dirty = false) {
  editor.value = text;
  editorDirty = dirty;
  updateEditorStatus();
  $('editor-status').textContent = dirty ? 'Save to use these edits in replies.' : 'Saved notes are used in future replies.';
  if (!editingNotes) refreshReader();
}

async function keepEditorDraft() {
  clearTimeout(editorTimer);
  editorTimer = null;
  const text = editor.value;
  try {
    await store.set('editorDraft', {text, updated: Date.now()});
    if (editorDirty && editor.value === text) $('editor-status').textContent = 'Edits kept in this browser. Save to use them in replies.';
  } catch {
    $('editor-status').textContent = 'Could not keep your edits. Try saving the reference.';
  }
}

editor.addEventListener('input', () => {
  editorDirty = true;
  updateEditorStatus();
  $('editor-status').textContent = 'Keeping your edits in this browser…';
  clearTimeout(editorTimer);
  editorTimer = setTimeout(keepEditorDraft, 600);
});
editor.addEventListener('blur', () => { if (editorDirty && editorTimer) keepEditorDraft(); });

async function runReferenceUpdate(update) {
  if (updatingReference) return;
  updatingReference = true;
  const controls = ['pick-reference', 'refresh-reference', 'resume-index', 'restore-reference'].map($);
  controls.forEach(control => { control.disabled = true; });
  editor.readOnly = true;
  updateEditorStatus();
  try {
    await navigator.locks.request('my-voice-reference', {ifAvailable: true}, async lock => {
      if (!lock) throw new Error('The reference is updating in another tab.');
      await update();
    });
  } catch (error) {
    notice(error.message, true);
  } finally {
    updatingReference = false;
    controls.forEach(control => { control.disabled = false; });
    editor.readOnly = false;
    updateEditorStatus();
  }
}

async function buildIndex() {
  try {
    await indexReference(store, profile, progress);
    notice('Your reference is indexed and ready.');
  } catch (error) {
    throw new Error(`Your notes are saved. The search index could not finish. ${error.message}`);
  }
}

async function ingest(file, handle = null) {
  if (!file?.size) throw new Error('Choose a non-empty text file.');
  if (file.size > 25 * 1024 * 1024) throw new Error('Choose a text file under 25 MB.');
  const text = await file.text();
  if (editorDirty && editor.value !== text) {
    await store.set('editorBackup', {text: editor.value, updated: Date.now()});
    $('restore-reference').hidden = false;
  }
  clearTimeout(editorTimer);
  editorTimer = null;
  profile = await importReference(store, text, {name: file.name, modified: file.lastModified, size: file.size});
  await store.set('editorDraft', null);
  setEditor(text);
  await store.set('fileHandle', handle);
  fileHandle = handle;
  showProfile();
  notice('Reference saved. Building the search index…');
  await buildIndex();
}

$('pick-reference').addEventListener('click', async () => {
  try {
    if (!window.showOpenFilePicker) {
      $('fallback-file').click();
      return;
    }
    const [handle] = await window.showOpenFilePicker({
      multiple: false,
      types: [{description: 'Text or Markdown', accept: {'text/plain': ['.txt'], 'text/markdown': ['.md', '.markdown']}}]
    });
    const file = await handle.getFile();
    await runReferenceUpdate(() => ingest(file, handle));
  } catch (error) {
    if (error.name === 'SecurityError' || error.name === 'NotAllowedError') $('fallback-file').click();
    else if (error.name !== 'AbortError') notice(error.message, true);
  }
});
$('fallback-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) await runReferenceUpdate(() => ingest(file));
});
$('refresh-reference').addEventListener('click', async () => {
  try {
    if (editorDirty) throw new Error('Save or export your unsaved edits before checking for file updates.');
    const permission = await fileHandle.requestPermission({mode: 'read'});
    if (permission !== 'granted') throw new Error('Allow file access to check for updates.');
    await runReferenceUpdate(async () => {
      const file = await fileHandle.getFile();
      if (file.lastModified !== profile?.modified || file.size !== profile?.fileSize) await ingest(file, fileHandle);
      else {
        await buildIndex();
        notice('Reference file is up to date.');
      }
    });
  } catch (error) {
    notice(error.message, true);
  }
});
$('resume-index').addEventListener('click', () => runReferenceUpdate(buildIndex));
$('save-reference').addEventListener('click', () => runReferenceUpdate(() => {
  const file = new File([editor.value], profile?.name || 'this-is-me.md', {type: 'text/plain'});
  return ingest(file);
}));
$('export-reference').addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([editor.value], {type: 'text/plain;charset=utf-8'}));
  const link = document.createElement('a');
  link.href = url;
  link.download = profile?.name || 'this-is-me.md';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notice('Reference backup downloaded.');
});
$('restore-reference').addEventListener('click', () => runReferenceUpdate(async () => {
  const backup = await store.get('editorBackup');
  if (typeof backup?.text !== 'string') return;
  setEditor(backup.text, true);
  setReadingMode(true);
  await keepEditorDraft();
  notice('Earlier edits restored in the editor.');
}));

const [referenceText, editorDraft, editorBackup] = await Promise.all([
  store.get('referenceText'), store.get('editorDraft'), store.get('editorBackup')
]);
if (typeof editorDraft?.text === 'string' && (!profile || editorDraft.updated > profile.imported)) {
  setEditor(editorDraft.text, true);
} else {
  setEditor(referenceText?.hash === profile?.hash ? referenceText?.text || '' : '');
}
$('restore-reference').hidden = typeof editorBackup?.text !== 'string';
showProfile();
showView();
if (profile) {
  const old = await store.referenceChunks(profile.hash);
  progress(old.filter(chunk => chunk.vector?.length).length, profile.chunks);
}

const questionInput=$('question-input'),answerInput=$('answer-input');
let editingQuestion=null,questionDraftTimer=null,questionDraftWrite=Promise.resolve();
function questionFormState(){return {question:questionInput.value,answer:answerInput.value,editingId:editingQuestion,updated:Date.now()};}
function setQuestionMode(){
  $('question-form-title').textContent=editingQuestion?'Edit an answer':'Add an answer';
  $('question-save').textContent=editingQuestion?'Save changes':'Add answer';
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
  const expanded = new Set([...list.querySelectorAll('details[open]')].map(item => item.dataset.id));
  const wasEmpty = !list.querySelector('details');
  list.replaceChildren();
  $('question-count').textContent=questions.length ? String(questions.length) : '';
  $('questions-export').disabled=!questions.length;
  if(!questions.length){const empty=document.createElement('p');empty.className='question-empty';empty.textContent='Your saved answers will appear here.';list.append(empty);return;}
  for(const [index,item] of questions.entries()){
    const card=document.createElement('details');card.className='question-item';card.dataset.id=item.id;
    card.open = expanded.has(item.id) || (wasEmpty && index === 0);
    const title=document.createElement('summary');title.textContent=item.question;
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
    await clearQuestionForm();await renderQuestions();notice('Question and answer saved. Reddit Bot for Posts will use them when relevant.');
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
    if(data?.format!=='my-voice-questions'||data.version!==1||!Array.isArray(data.questions)||data.questions.length>2000)throw new Error('Choose a Reddit Bot for Posts questions backup file.');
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
