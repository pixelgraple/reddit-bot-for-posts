import {openStore} from './storage.mjs';
import {importReference,indexReference,generateReply} from './engine.mjs';
import {health,CHAT_MODEL} from './ollama.mjs';
import {normalizeSettings,wordCount,clamp} from './core.mjs';
import {scanFeed,previousComments,verifiedRedditUsername,RedditAccountError,send,openPost,readPost} from './browser.mjs';

const $=id=>document.getElementById(id), store=await openStore();
const sourceId=Number(new URL(location.href).searchParams.get('source'))||0;
let profile=await store.get('profile'), candidates=[], activeSub='', indexing=null, stopping=false, running=false, latestPost=null, editorDirty=false, editorTimer=null, questionTotal=0;
function notice(text,error=false){const el=$('notice'),wrap=$('notice-wrap');wrap.hidden=!text;el.textContent=text;el.classList.toggle('error',error);wrap.classList.toggle('error',error);wrap.setAttribute('role',error?'alert':'status');}
$('notice-dismiss').addEventListener('click',()=>notice(''));
function switchPanel(name){for(const b of document.querySelectorAll('[data-panel]')){const selected=b.dataset.panel===name;b.classList.toggle('active',selected);b.setAttribute('aria-current',selected?'page':'false');}for(const p of document.querySelectorAll('.panel'))p.classList.toggle('active',p.id==='panel-'+name);const labels={test:'Test a reply',reference:'Your reference',batch:'Prepare a batch',history:'Review drafts'};$('page-name').textContent=labels[name]||'Reddit Bot for Posts';if(name==='history')renderHistory().catch(error=>notice(error.message,true));}
for(const button of document.querySelectorAll('[data-panel]'))button.addEventListener('click',()=>switchPanel(button.dataset.panel));
for(const button of document.querySelectorAll('[data-go]'))button.addEventListener('click',()=>switchPanel(button.dataset.go));

const settings=normalizeSettings(await store.get('writingSettings')||{});
if(!settings.model)settings.model=CHAT_MODEL;
function populateSettings(){for(const [id,key] of [['target-words','targetWords'],['creativity','creativity'],['context-chars','contextChars'],['typo','typo'],['always','always'],['model','model']])$(id).value=settings[key];updateOutputs();}
function updateOutputs(){$('words-output').textContent=$('target-words').value+' words';$('creativity-output').textContent=Number($('creativity').value).toFixed(2);$('context-output').textContent=Number($('context-chars').value).toLocaleString()+' characters';}
function readSettings(){return normalizeSettings({targetWords:$('target-words').value,creativity:$('creativity').value,contextChars:$('context-chars').value,typo:$('typo').value,always:$('always').value,model:$('model').value||CHAT_MODEL});}
populateSettings();for(const id of ['target-words','creativity','context-chars'])$(id).addEventListener('input',updateOutputs);
$('save-settings').addEventListener('click',async()=>{Object.assign(settings,readSettings());await store.set('writingSettings',settings);notice('Writing settings saved on this computer.');});

async function serviceStatus(){
  try {const models=await health(),names=models.map(x=>x.name);const hasChat=names.some(n=>n.startsWith(readSettings().model));const hasIndex=names.some(n=>n.startsWith('nomic-embed-text'));
    $('service-status').textContent=hasChat&&hasIndex?'● Local AI ready':`● AI online · ${hasChat?'':'writing model missing '}${hasIndex?'':'index model missing'}`;
    $('service-status').classList.toggle('error',!hasChat||!hasIndex);
  } catch {$('service-status').textContent='● Local AI is unavailable';$('service-status').classList.add('error');}
}
serviceStatus();
function showProfile(){
  $('reference-name').textContent=profile?profile.name:'Choose your reference file';
  $('reference-short').textContent=profile?profile.name:questionTotal?`${questionTotal} saved ${questionTotal===1?'answer':'answers'}`:'No reference file selected';
  $('reference-detail').textContent=profile?`${profile.chars.toLocaleString()} characters · ${profile.chunks.toLocaleString()} searchable passages. The original file remains where you saved it.`:'The original file stays where you keep it. A searchable local copy is saved in this browser.';
  $('refresh-reference').disabled=!profile;
}
function progress(done,total){$('index-label').textContent=`Indexed ${done.toLocaleString()} of ${total.toLocaleString()} passages`;$('index-progress').max=Math.max(1,total);$('index-progress').value=done;if(done<total)$('test-progress').textContent=`Indexing your notes: ${done.toLocaleString()} / ${total.toLocaleString()}`;else if($('test-progress').textContent.startsWith('Indexing your notes:'))$('test-progress').textContent='Preparing your notes and writing a reply…';}
function editorCount(){$('reference-count').textContent=$('reference-editor').value.length.toLocaleString()+' characters';}
function setEditor(text,dirty=false){$('reference-editor').value=text;editorDirty=dirty;editorCount();$('editor-status').textContent=dirty?'Unsaved changes are kept as a local draft. Save and index them to use them in replies.':'The reference shown here is the version used for replies.';}
async function keepEditorDraft(){await store.set('editorDraft',{text:$('reference-editor').value,updated:Date.now()});}
$('reference-editor').addEventListener('input',()=>{editorDirty=true;editorCount();$('editor-status').textContent='Saving your local draft…';clearTimeout(editorTimer);editorTimer=setTimeout(async()=>{try{await keepEditorDraft();$('editor-status').textContent='Local draft saved. Save and index it to use these changes in replies.';}catch(error){$('editor-status').textContent='Could not save the local draft: '+error.message;}},1000);});
$('reference-editor').addEventListener('blur',()=>{if(editorDirty&&editorTimer){clearTimeout(editorTimer);editorTimer=null;keepEditorDraft().catch(error=>notice('Could not save the local draft: '+error.message,true));}});
async function indexCurrent(){
  if(indexing)return indexing;
  if(!profile)return [];
  indexing=indexReference(store,profile,progress);
  try{return await indexing;}finally{indexing=null;}
}
async function ingest(file,handle=null){
  if(indexing)throw new Error('Please wait for the current reference index to finish before importing another file.');
  if(!file || file.size===0)throw new Error('Choose a non-empty text file.');
  if(file.size>25*1024*1024)throw new Error('This file is over 25 MB. Split it into a smaller text file for now.');
  const text=await file.text();
  if(editorDirty && $('reference-editor').value!==text){await store.set('editorBackup',{text:$('reference-editor').value,updated:Date.now()});$('restore-reference').hidden=false;}
  clearTimeout(editorTimer);editorTimer=null;
  profile=await importReference(store,text,{name:file.name,modified:file.lastModified,size:file.size});
  await store.set('editorDraft',null);setEditor(text);
  await store.set('fileHandle',handle);showProfile();notice('Reference imported. Building its local search index…');
  await indexCurrent();notice('Your reference is indexed and ready.');
}
async function syncFile(interactive=false){
  const handle=await store.get('fileHandle');if(!handle)return;
  let permission=await handle.queryPermission({mode:'read'});
  if(permission!=='granted'&&interactive)permission=await handle.requestPermission({mode:'read'});
  if(permission!=='granted')throw new Error('Click “Check for updates” in Your reference to allow reading your file again.');
  const file=await handle.getFile();
  if(!profile||file.lastModified!==profile.modified||file.size!==profile.fileSize){
    if(editorDirty)throw new Error('Save or export your unsaved reference edits before refreshing the imported file.');
    await ingest(file,handle);
  }
}
$('pick-reference').addEventListener('click',async()=>{
  try {
    if(window.showOpenFilePicker){
      const [handle]=await window.showOpenFilePicker({multiple:false,types:[{description:'Text or Markdown',accept:{'text/plain':['.txt','.md'],'text/markdown':['.md']}}]});
      const file=await handle.getFile();await ingest(file,handle);
    } else $('fallback-file').click();
  } catch(error){if(error.name!=='AbortError')notice(error.message,true);}
});
$('fallback-file').addEventListener('change',async event=>{try{await ingest(event.target.files[0]);notice('Reference indexed. Re-import the file after you edit it.');}catch(error){notice(error.message,true);}finally{event.target.value='';}});
$('refresh-reference').addEventListener('click',async()=>{try{const handle=await store.get('fileHandle');if(!handle){$('fallback-file').click();return;}await syncFile(true);await indexCurrent();notice('Reference file is up to date.');}catch(error){notice(error.message,true);}});
$('save-reference').addEventListener('click',async()=>{try{const text=$('reference-editor').value;await ingest(new File([text],profile?.name||'this-is-me.md',{type:'text/plain',lastModified:Date.now()}),null);}catch(error){notice(error.message,true);}});
$('export-reference').addEventListener('click',()=>{const text=$('reference-editor').value;if(!text.trim()){notice('There is no reference text to export.',true);return;}const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='this-is-me.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);notice('A text backup was downloaded.');});
$('restore-reference').addEventListener('click',async()=>{const backup=await store.get('editorBackup');if(!backup?.text)return;setEditor(backup.text,true);await keepEditorDraft();notice('Earlier unsaved text restored in the editor. Save and index it when ready.');});
const referenceText=await store.get('referenceText'),editorDraft=await store.get('editorDraft'),editorBackup=await store.get('editorBackup');
if(editorDraft?.text && (!profile||editorDraft.updated>profile.imported))setEditor(editorDraft.text,true);
else if(referenceText && profile && referenceText.hash===profile.hash)setEditor(referenceText.text);
else setEditor('');
if(editorBackup?.text)$('restore-reference').hidden=false;
showProfile();if(profile){const old=await store.referenceChunks(profile.hash);progress(old.filter(c=>c.vector?.length).length,profile.chunks);}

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
  if(!questions.length){const empty=document.createElement('p');empty.className='question-empty';empty.textContent='No questions saved yet. Add one above to help the bot get to know you.';list.append(empty);return;}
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
    await clearQuestionForm();await renderQuestions();notice('Question and answer saved. The bot will use them when relevant.');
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
    const link=document.createElement('a');link.href=url;link.download='reddit-bot-questions.json';link.click();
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

function showReferences(reference){
  const parent=$('used-notes');parent.replaceChildren();
  if(!reference.sections.length){parent.textContent='No relevant passages were found.';return;}
  for(const section of reference.sections){const item=document.createElement('div');item.className='passage';const heading=document.createElement('strong');heading.textContent=section.heading;item.append(heading,document.createTextNode(section.text));parent.append(item);}
}
async function generate(post){if(editorDirty)throw new Error('Save and index your reference edits before generating a reply.');await syncFile(false);await indexCurrent();await store.set('writingSettings',readSettings());return generateReply(store,post,readSettings(),progress);}
async function testReply(){
  const button=$('test-generate');button.disabled=true;$('regenerate').disabled=true;notice('');
  try {
    latestPost={title:$('test-title').value.trim(),body:$('test-body').value.trim()};
    $('test-progress').textContent='Preparing your notes and writing a reply…';
    const result=await generate(latestPost);$('test-output').value=result.reply;showReferences(result.reference);$('result-card').hidden=false;
    $('word-count').textContent=result.count+' words';$('test-progress').textContent='';notice('Reply generated locally. Check the notes used and adjust your settings as needed.');
  } catch(error){$('test-progress').textContent='';notice(error.message,true);} finally{button.disabled=false;$('regenerate').disabled=false;}
}
$('test-generate').addEventListener('click',testReply);$('regenerate').addEventListener('click',testReply);
$('test-output').addEventListener('input',()=>$('word-count').textContent=wordCount($('test-output').value)+' words');
$('copy-output').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('test-output').value);notice('Reply copied.');}catch{notice('Could not access the clipboard. Select and copy the text instead.',true);}});

const draftEdits=new Map(),draftTimers=new Map();
let approval=null;
function renderCandidates(){const list=$('candidate-list');list.replaceChildren();for(const p of candidates){const item=document.createElement('div');item.className='candidate';item.textContent=p.title;list.append(item);}}
async function describeSource(){
  if(!sourceId){$('source-label').value='Open the extension from Reddit';$('scan-posts').disabled=true;return;}
  try{
    const t=await chrome.tabs.get(sourceId),url=t.url||'';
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
  const response = await chrome.runtime.sendMessage({type:'posting:' + type, ...data});
  if (!response?.ok) throw new Error(response?.error || 'The posting queue did not respond. Refresh to check the schedule.');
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
  try {
    if (mode === 'auto' || ($('check-history').checked && !account)) {
      $('batch-status').textContent = 'Checking the signed-in Reddit account…';
      account = await verifiedRedditUsername(account, sourceId);
    }
    if (mode === 'auto' && !window.confirm(`Schedule these replies as u/${account} in r/${activeSub}? The first reply waits 15–35 minutes. Each later reply waits another 15–35 minutes after Reddit confirms the previous one.`)) {
      $('batch-status').textContent = 'Automatic posting cancelled.';
      return;
    }
    await syncFile(false);await indexCurrent();let already=new Set();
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
        const result=await generate(post);
        const draft={id,postId:candidate.id,subreddit:activeSub,url:post.url||candidate.url,title:post.title||candidate.title,body:post.body,createdUtc:post.createdUtc||candidate.createdUtc,reply:result.reply,sections:result.reference.sections,status:'draft',updated:Date.now()};
        if(!await store.saveNewDraft(draft)){skipped++;continue;}
        created++;await renderHistory();
        if(mode==='auto'&&!stopping){
          await postingCommand('add',{id:draft.id,reply:draft.reply,account});
          queued++;already.add(candidate.id);await renderHistory();
        }
      } catch(error){$('batch-status').textContent=`Stopped on ${candidate.title}: ${error.message}`;notice(error.message,true);stopping=true;}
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
chrome.runtime.onMessage.addListener(message => {
  if (message?.type === 'posting:changed') renderHistory().catch(error => notice(error.message, true));
});

async function renderHistory(){
  const version = ++historyVersion;
  const [drafts, savedQueue] = await Promise.all([store.drafts(),store.get('postingQueue')]);
  if (version !== historyVersion) return;
  const queue = savedQueue || {ids:[]};
  const positions = new Map(queue.ids.map((id, index) => [id, index + 1]));
  const afterQueue = queue.ids.length + 1;
  drafts.sort((a,b) => (positions.get(a.id) ?? afterQueue) - (positions.get(b.id) ?? afterQueue) || b.updated - a.updated);
  renderPostingQueue(queue, drafts);
  const list=$('draft-list');
  const pending=drafts.filter(d=>['draft','approved'].includes(d.status)&&String(d.reply||'').trim()).length;
  for(const badge of document.querySelectorAll('.review-count')){badge.textContent=String(pending);badge.hidden=!pending;}
  $('review-summary').textContent=pending?`${pending} ${pending===1?'draft':'drafts'} waiting for review`:'No drafts waiting for review';
  // Do not replace an editor while the user is typing; the next refresh will include new cards.
  if(list.contains(document.activeElement)&&document.activeElement.tagName==='TEXTAREA')return;
  list.replaceChildren();
  if(!drafts.length){const empty=document.createElement('div');empty.className='card';empty.textContent='Your drafts will appear here as they are created.';list.append(empty);return;}
  for(const draft of drafts){
    const box=document.createElement('article');box.className='draft';
    const state=document.createElement('span');state.className='draft-status'+(['locked','failed','uncertain','submitting'].includes(draft.status)?' problem':'');
    const states={draft:'READY TO REVIEW',approved:'READY TO REVIEW',queued:'QUEUED',preparing:'OPENING POST',posted:'POSTED',locked:'LOCKED OR ARCHIVED',failed:'NEEDS ATTENTION',uncertain:'CHECK REDDIT BEFORE RETRYING',submitting:'SUBMISSION IN PROGRESS',rejected:'SKIPPED'};
    state.textContent=draft.status==='queued' ? `#${positions.get(draft.id)} IN POSTING QUEUE · u/${draft.postingAccount}` : states[draft.status]||String(draft.status||'DRAFT').toUpperCase();
    const title=document.createElement('h3');title.textContent=draft.title||'Untitled post';
    const meta=document.createElement('div');meta.className='meta';meta.textContent=`r/${draft.subreddit} · ${new Date(draft.updated).toLocaleString()} · `;
    const link=document.createElement('a');link.href=draft.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='View original post ↗';meta.append(link);
    box.append(state,title,meta);
    if(draft.body){const details=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('div');summary.textContent='Read the original post';body.className='passage';body.textContent=draft.body;details.append(summary,body);box.append(details);}
    if(draft.status==='locked'&&!draft.reply){const explanation=document.createElement('p');explanation.className='hint';explanation.textContent='This post was marked locked. It will be checked again if you prepare it in a new batch.';box.append(explanation);list.append(box);continue;}
    const text=document.createElement('textarea');text.rows=5;text.value=draftEdits.has(draft.id)?draftEdits.get(draft.id):(draft.reply||'');text.setAttribute('aria-label',`Reply to ${draft.title}`);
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
    box.append(buttons);list.append(box);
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
