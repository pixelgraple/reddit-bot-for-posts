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
    drafts:()=>requestResult(db.transaction('drafts','readonly').objectStore('drafts').getAll()),
    referenceChunks:hash=>requestResult(db.transaction('referenceChunks','readonly').objectStore('referenceChunks').getAll(IDBKeyRange.bound(hash+':',hash+':\uffff'))),
    saveChunks:async(chunks)=>{
      const tx=db.transaction('referenceChunks','readwrite');
      const done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);});
      const object=tx.objectStore('referenceChunks');for(const chunk of chunks)object.put(chunk);await done;
    },
  };
}
