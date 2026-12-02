import {IMPORTED_FILE,LIBRARY_KEY,activeReference,emptyLibrary} from './personas.mjs';
const requestResult=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});

const reviewDraftStates = new Set(['draft', 'approved', 'failed', 'locked', 'rejected']);
export const isReviewDraft = draft => reviewDraftStates.has(draft.status ?? 'draft');
const emptyQueue = () => ({ids: [], nextAt: 0, activeId: null, paused: ''});

export function waitingReplyIds(queue, drafts) {
  const ids = new Set(queue.ids);
  for (const draft of drafts) {
    if (draft.status === 'queued') ids.add(draft.id);
  }
  ids.delete(queue.activeId);
  return ids;
}

export async function openStore() {
  const request=indexedDB.open('local-reddit-writer',2);
  request.onupgradeneeded=()=>{
    const db=request.result;
    if(!db.objectStoreNames.contains('settings'))db.createObjectStore('settings');
    if(!db.objectStoreNames.contains('drafts'))db.createObjectStore('drafts',{keyPath:'id'});
    if(!db.objectStoreNames.contains('referenceChunks'))db.createObjectStore('referenceChunks',{keyPath:'key'});
  };
  const db=await requestResult(request);
  const read=async(store,key)=>requestResult(db.transaction(store,'readonly').objectStore(store).get(key));
  const write=async(store,value,key)=>{
    const tx=db.transaction(store,'readwrite');const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);});
    const object=tx.objectStore(store);key===undefined?object.put(value):object.put(value,key);await done;
  };
  // Read and change a single settings record in one transaction across studio tabs.
  const updateSetting=(key,initial,update)=>new Promise((resolve,reject)=>{
    const tx=db.transaction('settings','readwrite'),object=tx.objectStore('settings');
    let result, failure;
    const request=object.get(key);
    request.onsuccess=()=>{
      try {
        const value=initial(request.result);
        result=update(value);
        if(result!==false)object.put(value,key);
      } catch(error) { failure=error;tx.abort(); }
    };
    tx.oncomplete=()=>resolve(result);
    tx.onabort=tx.onerror=()=>reject(failure||tx.error||new Error('The changes could not be saved.'));
  });

  async function transaction(names, mode, action) {
    const tx = db.transaction(names, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('The drafts and queue could not be updated.'));
    });
    try {
      const result = await action(...names.map(name => tx.objectStore(name)));
      await done;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* The transaction already finished. */ }
      await done.catch(() => {});
      throw error;
    }
  }
  const reviewTransaction = (mode, action) => transaction(['settings','drafts'],mode,action);
  const changeSettings = action => transaction(['settings'],'readwrite',action);

  // Earlier releases shared a single editor between typing and importing.
  // Keep that editable copy. An identifiable file gets its own saved source.
  if (!Object.hasOwn((await read('settings',LIBRARY_KEY)) ?? {}, 'file')) {
    await changeSettings(async settings => {
      const saved = await requestResult(settings.get(LIBRARY_KEY));
      if (saved && Object.hasOwn(saved,'file')) return;
      const library = saved ?? emptyLibrary();
      library.file = null;
      const [profile,handle] = await Promise.all(['profile','fileHandle'].map(key=>requestResult(settings.get(key))));
      if (profile?.hash && (handle || (profile.name && !['this-is-me.md','Reference file'].includes(profile.name)))) {
        const [text,draft] = await Promise.all(['referenceText','editorDraft'].map(key=>requestResult(settings.get(key))));
        if (text?.hash === profile.hash) {
          library.file = profile;
          settings.put(text,'importedReferenceText');
          if (!library.active && !(typeof draft?.text === 'string' && draft.updated >= profile.imported)) library.active = IMPORTED_FILE;
        }
      }
      settings.put(library,LIBRARY_KEY);
    });
  }

  return {
    get:(key)=>read('settings',key), set:(key,value)=>write('settings',value,key),
    updateWritingSettings:update=>updateSetting('writingSettings',value=>value??{},update),
    questions:async()=>{const items=await read('settings','questionAnswers');return Array.isArray(items)?items:[];},
    updateQuestions:update=>updateSetting('questionAnswers',items=>Array.isArray(items)?items:[],update),
    updateLibrary:update=>updateSetting(LIBRARY_KEY,value=>value??emptyLibrary(),update),
    saveManualReference:(profile,text,at) => changeSettings(async settings => {
      const library = await requestResult(settings.get(LIBRARY_KEY));
      if (activeReference(library)) throw Error('Switch to your manual reference before saving notes.');
      const draft = await requestResult(settings.get('editorDraft'));
      settings.put(profile,'profile');
      settings.put({hash:profile.hash,text},'referenceText');
      if (!draft || draft.updated <= at || draft.text === text) settings.delete('editorDraft');
    }),
    saveImportedReference:(profile,text,handle,expectedHash) => changeSettings(async settings => {
      const library = (await requestResult(settings.get(LIBRARY_KEY))) ?? emptyLibrary();
      if (expectedHash && (library.active !== IMPORTED_FILE || library.file?.hash !== expectedHash)) return false;
      settings.put({hash:profile.hash,text},'importedReferenceText');
      settings.put(handle ?? null,'fileHandle');
      library.file = profile;
      library.active = IMPORTED_FILE;
      settings.put(library,LIBRARY_KEY);
      return true;
    }),
    draft:(id)=>read('drafts',id), saveDraft:(draft)=>write('drafts',draft),
    drafts:()=>requestResult(db.transaction('drafts','readonly').objectStore('drafts').getAll()),
    saveNewDraft:async(draft)=>{
      const tx=db.transaction('drafts','readwrite'),object=tx.objectStore('drafts');let saved=false;
      const done=new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve(saved);tx.onabort=tx.onerror=()=>reject(tx.error);});
      const request=object.get(draft.id);
      request.onsuccess=()=>{const previous=request.result;const retryable=previous&&['locked','failed'].includes(previous.status)&&!String(previous.reply||'').trim();if(previous&&!retryable)return;object.put(draft);saved=true;};
      await done;return saved;
    },
    changeDraftStatus:async(id,expected,status)=>{
      const tx=db.transaction('drafts','readwrite'),object=tx.objectStore('drafts');let changed=null;
      const done=new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve(changed);tx.onabort=tx.onerror=()=>reject(tx.error);});
      const request=object.get(id);
      request.onsuccess=()=>{const draft=request.result;if(!draft||!expected.includes(draft.status))return;changed={...draft,status,updated:Date.now()};object.put(changed);};
      await done;return changed;
    },
    updateDraftReply:async(id,reply)=>{
      const tx=db.transaction('drafts','readwrite'),object=tx.objectStore('drafts');let saved=null;
      const done=new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve(saved);tx.onabort=tx.onerror=()=>reject(tx.error);});
      const request=object.get(id);
      request.onsuccess=()=>{const draft=request.result;if(!draft||!['draft','approved','rejected'].includes(draft.status))return;saved={...draft,reply,updated:Date.now()};object.put(saved);};
      await done;return saved;
    },
    // Update the queue and the affected draft in one commit. With no id, use
    // the head as seen inside this transaction, even if two studios are open.
    updatePostingQueue: (id, update) => reviewTransaction('readwrite', async (settings, drafts) => {
      const queue = (await requestResult(settings.get('postingQueue'))) ?? emptyQueue();
      const target = id || queue.ids[0];
      const draft = target ? await requestResult(drafts.get(target)) : null;
      const result = update(queue, draft);
      if (result !== false) {
        settings.put(queue, 'postingQueue');
        if (draft) drafts.put(draft);
      }
      return result;
    }),
    reviewState: () => reviewTransaction('readonly', async (settings, drafts) => {
      const [items, queue, lastClear] = await Promise.all([
        requestResult(drafts.getAll()),
        requestResult(settings.get('postingQueue')),
        requestResult(settings.get('lastReviewClear')),
      ]);
      return {drafts: items, queue: queue ?? emptyQueue(), lastClearCount: lastClear?.length ?? 0};
    }),
    clearReviewItems: (clearDrafts, clearQueue) => reviewTransaction('readwrite', async (settings, drafts) => {
      const [items, savedQueue] = await Promise.all([
        requestResult(drafts.getAll()),
        requestResult(settings.get('postingQueue')),
      ]);
      const queue = savedQueue ?? emptyQueue();
      const queueCount = clearQueue ? waitingReplyIds(queue, items).size : 0;
      const removed = [];
      let draftCount = 0;
      for (const draft of items) {
        if (draft.id === queue.activeId) continue;
        if (clearDrafts && isReviewDraft(draft)) draftCount++;
        else if (!clearQueue || draft.status !== 'queued') continue;
        removed.push(draft);
        drafts.delete(draft.id);
      }
      if (clearQueue) {
        // Keep a submission the worker has already claimed. Any old alarm
        // sees the empty schedule when it tries to claim a waiting reply.
        queue.ids = queue.activeId ? [queue.activeId] : [];
        queue.nextAt = 0;
        queue.paused = '';
        settings.put(queue, 'postingQueue');
      }
      if (removed.length) settings.put(removed, 'lastReviewClear');
      return {draftCount, queueCount};
    }),
    restoreReviewItems: () => reviewTransaction('readwrite', async (settings, drafts) => {
      const [lastClear, keys] = await Promise.all([
        requestResult(settings.get('lastReviewClear')),
        requestResult(drafts.getAllKeys()),
      ]);
      const existing = new Set(keys);
      let restored = 0;
      let skipped = 0;
      for (const draft of lastClear ?? []) {
        if (existing.has(draft.id)) {
          skipped++;
          continue;
        }
        if (draft.status === 'queued') {
          draft.status = 'draft';
          delete draft.postingAccount;
          delete draft.postingError;
        }
        drafts.add(draft);
        restored++;
      }
      settings.delete('lastReviewClear');
      return {restored, skipped};
    }),
    referenceChunks:hash=>requestResult(db.transaction('referenceChunks','readonly').objectStore('referenceChunks').getAll(IDBKeyRange.bound(hash+':',hash+':\uffff'))),
    saveChunks:async(chunks)=>{
      const tx=db.transaction('referenceChunks','readwrite');
      const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);});
      const object=tx.objectStore('referenceChunks');for(const chunk of chunks)object.put(chunk);await done;
    },
  };
}
