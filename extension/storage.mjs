const requestResult=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});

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
  // Keep question edits and embedding-cache updates atomic across studio tabs.
  const updateQuestions=update=>new Promise((resolve,reject)=>{
    const tx=db.transaction('settings','readwrite'),object=tx.objectStore('settings');
    let result, failure;
    const request=object.get('questionAnswers');
    request.onsuccess=()=>{
      try {
        const questions=Array.isArray(request.result)?request.result:[];
        result=update(questions);
        if(result!==false)object.put(questions,'questionAnswers');
      } catch(error) { failure=error;tx.abort(); }
    };
    tx.oncomplete=()=>resolve(result);
    tx.onabort=tx.onerror=()=>reject(failure||tx.error||new Error('The questions could not be saved.'));
  });
  return {
    get:(key)=>read('settings',key), set:(key,value)=>write('settings',value,key),
    questions:async()=>{const items=await read('settings','questionAnswers');return Array.isArray(items)?items:[];},
    updateQuestions,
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
    updatePostingQueue:async(id,update)=>{
      const tx=db.transaction(['settings','drafts'],'readwrite');
      const settings=tx.objectStore('settings'),drafts=tx.objectStore('drafts');
      const done=new Promise((resolve,reject)=>{
        tx.oncomplete=resolve;
        tx.onabort=()=>reject(tx.error || new Error('The posting queue could not be saved.'));
      });
      try {
        const queue=await requestResult(settings.get('postingQueue')) ||
          {ids:[],nextAt:0,activeId:null,paused:''};
        const target=id || queue.ids[0];
        const draft=target ? await requestResult(drafts.get(target)) : null;
        const result=update(queue,draft);
        if(result!==false) {
          settings.put(queue,'postingQueue');
          if(draft)drafts.put(draft);
        }
        await done;
        return result;
      } catch(error) {
        try { tx.abort(); } catch { /* The transaction already finished. */ }
        await done.catch(()=>{});
        throw error;
      }
    },
    referenceChunks:hash=>requestResult(db.transaction('referenceChunks','readonly').objectStore('referenceChunks').getAll(IDBKeyRange.bound(hash+':',hash+':\uffff'))),
    saveChunks:async(chunks)=>{
      const tx=db.transaction('referenceChunks','readwrite');
      const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);});
      const object=tx.objectStore('referenceChunks');for(const chunk of chunks)object.put(chunk);await done;
    },
  };
}
