import {chunkReference,chunkAnswer,chooseReference,normalizeSettings,buildMessages,validateReply} from './core.mjs';
import {embed,chat} from './ollama.mjs';

async function digest(text) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

export async function importReference(store,text,metadata={}) {
  if(typeof text!=='string' || !text.trim())throw new Error('The reference file is empty.');
  const hash=await digest(text),chunks=chunkReference(text);
  if(!chunks.length)throw new Error('The reference file contains no readable text.');
  const existing=await store.referenceChunks(hash);
  if(existing.length!==chunks.length){
    // Reuse embeddings for unchanged passages when the user edits a long file.
    // The previous index is kept until the new one has been saved.
    const previousProfile=await store.get('profile');
    const previous=previousProfile?.hash && previousProfile.hash!==hash ? await store.referenceChunks(previousProfile.hash) : [];
    const reusable=new Map();
    for(const chunk of [...previous,...existing])if(Array.isArray(chunk.vector)&&chunk.vector.length)reusable.set(chunk.heading+'\u0000'+chunk.text,chunk.vector);
    for(let i=0;i<chunks.length;i+=100){
      const batch=chunks.slice(i,i+100).map(chunk=>({...chunk,key:hash+':'+String(chunk.id).padStart(8,'0'),hash,vector:reusable.get(chunk.heading+'\u0000'+chunk.text)||null}));
      await store.saveChunks(batch);
    }
  }
  const profile={hash,name:String(metadata.name||'Reference file'),chars:text.length,chunks:chunks.length,fileSize:Number(metadata.size||0),
    modified:Number(metadata.modified||0),imported:Date.now()};
  await store.set('referenceText',{hash,text});
  await store.set('profile',profile);
  return profile;
}

export async function indexReference(store,profile,onProgress=()=>{}) {
  const chunks=await store.referenceChunks(profile.hash);
  if(chunks.length!==profile.chunks)throw new Error('The reference file is incomplete. Import it again.');
  let done=chunks.filter(c=>Array.isArray(c.vector)&&c.vector.length>0).length;
  onProgress(done,chunks.length);
  for(let start=0;start<chunks.length;start+=12){
    const pending=chunks.slice(start,start+12).filter(c=>!Array.isArray(c.vector)||!c.vector.length);
    if(!pending.length)continue;
    const vectors=await embed(pending.map(c=>`search_document: ${c.heading}\n${c.text}`));
    for(let i=0;i<pending.length;i++)pending[i].vector=vectors[i];
    await store.saveChunks(pending);done+=pending.length;onProgress(done,chunks.length);
  }
  return chunks;
}

// Questions live alongside the existing reference, so editing one never replaces
// the user's notes. Cache embeddings only while their question and answer match.
export async function indexQuestions(store,entries) {
  const prepared=entries.map(entry=>{
    const parts=chunkAnswer(entry.answer);
    const cached=entry.vectorVersion===1 && Array.isArray(entry.vectors) &&
      entry.vectors.length===parts.length && entry.vectors.every(v=>Array.isArray(v)&&v.length);
    return {entry,parts,vectors:cached?entry.vectors.slice():Array(parts.length).fill(null)};
  });
  const pending=[];
  for(const item of prepared)for(let i=0;i<item.parts.length;i++)if(!item.vectors[i])pending.push({item,i});
  for(let start=0;start<pending.length;start+=12) {
    const batch=pending.slice(start,start+12);
    const vectors=await embed(batch.map(({item,i})=>`search_document: Question: ${item.entry.question}\nMy answer: ${item.parts[i]}`));
    for(let i=0;i<batch.length;i++)batch[i].item.vectors[batch[i].i]=vectors[i];
  }
  if(pending.length) {
    let changed=false;
    await store.updateQuestions(current=>{
      if(current.length!==entries.length || current.some((entry,i)=>
        entry.id!==entries[i].id || entry.question!==entries[i].question || entry.answer!==entries[i].answer)) {
        changed=true;return false;
      }
      for(let i=0;i<current.length;i++) {
        current[i].vectorVersion=1;
        current[i].vectors=prepared[i].vectors;
      }
      return true;
    });
    if(changed)throw new Error('Your questions changed while they were being prepared. Please try again.');
  }
  return prepared.flatMap(item=>item.parts.map((text,i)=>({
    heading:`Question: ${item.entry.question}`,text:`My answer: ${text}`,vector:item.vectors[i]
  })));
}

export async function generateReply(store,post,rawSettings,onProgress=()=>{}) {
  if(!String(post.title||post.body||'').trim())throw new Error('Enter a post or question first.');
  const profile=await store.get('profile');
  const questions=await store.questions();
  if(!profile && !questions.length)throw new Error('Add a question and answer or create your reference before generating a reply.');
  const settings=normalizeSettings(rawSettings);
  const notes=profile?await indexReference(store,profile,onProgress):[];
  const answers=await indexQuestions(store,questions);
  const chunks=[...notes,...answers].map((chunk,id)=>({...chunk,id}));
  const query=[post.title,post.body].filter(Boolean).join('\n').slice(0,7000);
  const [queryVector]=await embed(`search_query: ${query}`);
  const reference=chooseReference(chunks,query,queryVector,settings.contextChars);
  const messages=buildMessages(post,reference.text,settings);
  let result=validateReply(await chat(messages,settings));
  if(!result.valid) {
    const correction=`Your previous draft was ${result.count} words. Rewrite it as a complete reply of 30 to 300 words, aiming for ${settings.targetWords}. Return only the reply.`;
    result=validateReply(await chat([...messages,{role:'assistant',content:result.reply},{role:'user',content:correction}],settings));
  }
  if(!result.valid)throw new Error(result.error+' Try again or adjust the length slider.');
  return {...result,reference,profile:{name:profile?.name||'Questions and answers',hash:profile?.hash||null},settings};
}
