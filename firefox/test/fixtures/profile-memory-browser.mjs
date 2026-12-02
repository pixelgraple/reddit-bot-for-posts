import {openStore} from '/extension/storage.mjs';
import {activeReference,emptyLibrary,enabledRows,installSheet,LIBRARY_KEY,setActive,setChoices} from '/extension/personas.mjs';
import {installProfileLibrary} from '/extension/profile-library.mjs';
import {expandedSheet,legacySheet} from './profile-memory-sheets.mjs';

const result=request=>new Promise((resolve,reject)=>{
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error);
});
function check(condition,message) {
  if (!condition) throw Error(message);
}

export async function exerciseStorage() {
  const listing=await (await fetch('/profiles/catalog.json')).json();
  const sources=await Promise.all(listing.profiles.map(async item=>(await fetch('/profiles/'+item.id+'.json')).json()));
  check(sources.length===30,'The storage fixture must contain all thirty profiles.');
  const library=emptyLibrary(), selected='mara-bell', next='harlan-moss';
  for (const source of sources) installSheet(library,legacySheet(source));
  library.active=selected;
  library.file={name:'Import.txt',hash:'saved-file'};
  library.items[selected].replyLength={min:85,max:170};
  setChoices(library,selected,'childhood',[3,7],false);

  const opening=indexedDB.open('local-reddit-writer',2);
  opening.onupgradeneeded=()=>{
    opening.result.createObjectStore('settings');
    opening.result.createObjectStore('drafts',{keyPath:'id'});
    opening.result.createObjectStore('referenceChunks',{keyPath:'key'});
  };
  const db=await result(opening);
  await result(db.transaction('settings','readwrite').objectStore('settings').put(library,LIBRARY_KEY));
  const raw=()=>result(db.transaction('settings').objectStore('settings').get(LIBRARY_KEY));
  const shardPrefix='fictionalProfileSheet:';
  const reads=[],writes=[],proto=IDBObjectStore.prototype;
  const get=proto.get,put=proto.put;
  let failAt=shardPrefix+sources[3].id;
  proto.get=function(key) {
    if (typeof key==='string' && key.startsWith(shardPrefix)) reads.push(key.slice(shardPrefix.length));
    return get.call(this,key);
  };
  proto.put=function(value,...args) {
    const [key]=args;
    if (typeof key==='string' && key.startsWith(shardPrefix)) {
      writes.push(key.slice(shardPrefix.length));
      if (key===failAt) throw Error('Simulated interrupted shard migration');
    }
    return put.call(this,value,...args);
  };
  let error;
  try {await openStore();} catch(caught) {error=caught;}
  check(error?.message==='Simulated interrupted shard migration','A failing migration should abort.');
  const savedAfterFailure=await raw();
  check(savedAfterFailure.items[selected].sheet.childhood.length===12,'An interrupted shard migration lost the original sheet.');
  const keys=await result(db.transaction('settings').objectStore('settings').getAllKeys());
  check(!keys.some(key=>key.startsWith(shardPrefix)),'Only part of a shard migration was committed.');
  failAt=null;
  const [first,second]=await Promise.all([openStore(),openStore()]);
  const index=await raw();
  check(Object.keys(index.items).length===30 && !Object.values(index.items).some(entry=>entry.sheet.childhood),
    'Full stories remained embedded in the profile index.');
  check(index.active===selected && index.file.hash==='saved-file','Selection or imported file changed on migration.');
  check(index.items[selected].replyLength.max===170 && index.items[selected].off.includes('childhood:7'),'Old settings were changed.');
  const complete=await first.get(LIBRARY_KEY);
  check(Object.values(complete.items).every(entry=>entry.sheet.adult.length===12),'The public get method returned incomplete sheets.');

  // Store a full-size edition so the switch and editor run against thousands of entries.
  const expanded=sources.map(expandedSheet);
  const reordered=expanded.find(sheet=>sheet.id===next);
  reordered.childhood=[...reordered.childhood.slice(0,12),...reordered.childhood.slice(12).reverse()];
  const size=expanded.reduce((n,s)=>n+s.childhood.length+s.adult.length,0);
  check(size===3768,'The browser fixture should exercise all 3,768 memory slots.');
  await first.updateLibrary(state=>{
    for (const sheet of expanded) {
      state.items[sheet.id].sheet=sheet;
      state.items[sheet.id].off=state.items[sheet.id].off.map(key=>key.replace(/^(childhood|adult):(\d+)$/,
        (_,phase,index)=>phase+':original-'+index.padStart(2,'0')));
    }
  });
  const reader=await openStore();
  reads.length=writes.length=0;
  const active=await reader.getLibraryView(null);
  check(reads.join(',')===selected && !writes.length,'Drafting fetched more than the active sheet.');
  check(activeReference(active).sheet.childhood.length>12 && !active.items[next].sheet.childhood,'An active-only view was incomplete or loaded other stories.');
  activeReference(active).sheet.childhood[0].text='Unsaved changes to a caller-owned snapshot.';
  check((await reader.getLibraryView(null)).items[selected].sheet.childhood[0].text!==activeReference(active).sheet.childhood[0].text,
    'Unsaved edits to a library snapshot leaked into a later read.');
  reads.length=0;
  await reader.updateLibrary(state=>setActive(state,next,true),[]);
  check(!reads.length && !writes.length,'Changing the active selection read or rewrote a story.');
  const switched=await reader.getLibraryView(null);
  check(reads.join(',')===next && activeReference(switched).sheet.id===next,'A switch failed to load the newly active sheet.');
  reads.length=0;
  const focus=expanded.find(s=>s.id===next);
  await Promise.all([
    reader.updateLibrary(state=>setChoices(state,next,'childhood',['original-00'],false),[next]),
    second.updateLibrary(state=>{state.items[next].replyLength={min:100,max:190};},[next])
  ]);
  const checked=(await reader.getLibraryView(null)).items[next];
  check(checked.replyLength.max===190 && checked.off.includes('childhood:original-00'),'Concurrent range/choice edits overwrote each other.');
  check(!writes.length,'A preference change rewrote an entire story sheet.');
  // Passing a partial card view into the legacy setter must never replace an
  // unloaded profile's full text with its small header.
  const partial=await reader.getLibraryView(null);
  check(!partial.items[selected].sheet.childhood,'The regression needs an unloaded profile header.');
  let incompleteError;
  try {await reader.set(LIBRARY_KEY,partial);} catch(error) {incompleteError=error;}
  check(/incomplete profile/i.test(incompleteError?.message??''),'The legacy setter accepted an incomplete view.');
  check(!writes.length,'Rejecting a partial view wrote a profile shard.');
  const intact=await reader.get(LIBRARY_KEY);
  check(intact.items[selected].sheet.childhood.length>12 && intact.items[next].sheet.childhood.length>12,
    'Rejecting a partial view must preserve all stored stories.');
  let scopedError;
  try {await reader.updateLibrary(state=>{state.items[selected].sheet={...state.items[selected].sheet};},[next]);}
  catch(error) {scopedError=error;}
  check(/incomplete profile/i.test(scopedError?.message??''),'A scoped update accepted an unloaded replacement sheet.');
  check(!writes.length,'Rejecting a scoped partial replacement wrote a profile shard.');
  const age=focus.childhood[0].age;
  const match=focus.childhood.find(row=>row.age===age && !row.id.startsWith('original-'));
  const indexOfMatch=focus.childhood.indexOf(match);
  // A reader with a cached older edition must see a committed replacement from another tab.
  const changedSummary='A corrected summary for the same story.';
  await second.updateLibrary(state=>{state.items[next].sheet.childhood[indexOfMatch].summary=changedSummary;});
  check((await reader.getLibraryView(null)).items[next].sheet.childhood[indexOfMatch].summary===changedSummary,'A tab kept stale story text.');
  check((await reader.get(LIBRARY_KEY)).items[selected].sheet.childhood.length>12,'General full-library access was lost after a switch.');
  const full=await reader.get(LIBRARY_KEY);
  check(full.items[selected].replyLength.max===170 && full.items[selected].off.includes('childhood:original-07'),'Another profile lost its preferences.');
  reads.length=writes.length=0;
  await installProfileLibrary(reader,()=>{});
  window.memoryTest={reads,writes, async selectedChoices() {
    const entry=(await reader.getLibraryView(null)).items[next];
    return enabledRows(entry,'childhood').map(row=>row.id);
  }};
  return {age,next,all:focus.childhood.length,indexOfMatch,idOfMatch:match.id,token:'token-'+next+'-childhood-'+match.id};
}
