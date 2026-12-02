import {chunkReference,chunkAnswer,chooseReference,normalizeSettings,buildMessages,validateReply,isTechnicalPost,isImageShowcase,isBriefShowcase,hasPersonalHistory,misreadsPostTopic,unsupportedShowcaseReply,SHOWCASE_WORDS} from './core.mjs';
import {embed,chat} from './ollama.mjs';
import {blocksAiComments,subredditName} from './community.mjs';
import {personaMaterial} from './personas.mjs';

const moderationReviewError='The draft assessed the post’s flair or rule compliance.';

function reviewsPostCompliance(reply) {
  const text=reply.replace(/[*_`]/g,'');
  return /\b(?:this|your) (?:post|submission) (?:complies with|follows|breaks|violates) (?:the |our )?(?:(?:subreddit|community|posting) )?rules\b/i.test(text)
    || /\b(?:flair\s*:\s*[^\n]{1,100}?|(?:the|your|this) flair)\s+is\s+(?:correct|incorrect|wrong|appropriate)\b/i.test(text)
    || /\b(?:this|it) is\b[^.!?\n]{0,80}\brule[- ]compliant\b/i.test(text);
}

async function digest(text) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

export async function prepareReference(store,text,metadata={},previousProfile=null) {
  if(typeof text!=='string' || !text.trim())throw new Error('The reference file is empty.');
  const hash=await digest(text),chunks=chunkReference(text);
  if(!chunks.length)throw new Error('The reference file contains no readable text.');
  const existing=await store.referenceChunks(hash);
  if(existing.length!==chunks.length){
    // Reuse embeddings for unchanged passages when the user edits a long file.
    // The previous index is kept until the new one has been saved.
    const previous=previousProfile?.hash && previousProfile.hash!==hash ? await store.referenceChunks(previousProfile.hash) : [];
    const reusable=new Map();
    for(const chunk of [...previous,...existing])if(Array.isArray(chunk.vector)&&chunk.vector.length)reusable.set(chunk.heading+'\u0000'+chunk.text,chunk.vector);
    for(let i=0;i<chunks.length;i+=100){
      const batch=chunks.slice(i,i+100).map(chunk=>({...chunk,key:hash+':'+String(chunk.id).padStart(8,'0'),hash,vector:reusable.get(chunk.heading+'\u0000'+chunk.text)||null}));
      await store.saveChunks(batch);
    }
  }
  return {hash,name:String(metadata.name||'Reference file'),chars:text.length,chunks:chunks.length,fileSize:Number(metadata.size||0),
    modified:Number(metadata.modified||0),imported:Date.now()};
}

export async function indexReference(store,profile,onProgress=()=>{},onQueue) {
  const chunks=await store.referenceChunks(profile.hash);
  if(chunks.length!==profile.chunks)throw new Error('The reference file is incomplete. Import it again.');
  let done=chunks.filter(c=>Array.isArray(c.vector)&&c.vector.length>0).length;
  onProgress(done,chunks.length);
  for(let start=0;start<chunks.length;start+=12){
    const pending=chunks.slice(start,start+12).filter(c=>!Array.isArray(c.vector)||!c.vector.length);
    if(!pending.length)continue;
    const vectors=await embed(pending.map(c=>`search_document: ${c.heading}\n${c.text}`),onQueue);
    for(let i=0;i<pending.length;i++)pending[i].vector=vectors[i];
    await store.saveChunks(pending);done+=pending.length;onProgress(done,chunks.length);
  }
  return chunks;
}

// Questions live alongside the existing reference, so editing one never replaces
// the user's notes. Cache embeddings only while their question and answer match.
export async function indexQuestions(store,entries,onQueue) {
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
    const vectors=await embed(batch.map(({item,i})=>`search_document: Question: ${item.entry.question}\nMy answer: ${item.parts[i]}`),onQueue);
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

export async function generateReply(store,post,rawSettings,onProgress=()=>{},learnedStyle=null,previousReply='',report,source=null,preview=false) {
  if(!String(post.title||post.body||'').trim())throw new Error('Enter a post or question first.');
  const subreddit=subredditName(post.subreddit);
  if(blocksAiComments(post.community?.rules))throw new Error('The rules for r/'+subreddit+' prohibit AI-written or automated comments.');
  const technical=isTechnicalPost(post);
  const showcase=isImageShowcase(post);
  const briefShowcase=isBriefShowcase(post);
  report?.({stage:'assembling'});
  const settings=normalizeSettings(rawSettings);
  const entry=source?.sheet ? source : null;
  const file=source?.file;
  const material=entry ? personaMaterial(entry) : null;
  if (source) {
    learnedStyle=null;
    settings.always='';
    if (material) settings.typo=material.hasTypos?'light':'none';
  }
  const onQueue=report ? queue=>report({stage:'queue',...queue}) : undefined;
  let profile=null;
  let reference={text:'',sections:[],mode:technical?'technical-advice':learnedStyle?.count?'comment-style':'post-context'};
  if(entry && !technical) {
    const query=[post.title,post.body].filter(Boolean).join('\n');
    reference=chooseReference(material.sections,query,[],settings.contextChars);
    reference.mode='fictional-profile';
  } else if(!technical) {
    profile=file || await store.get('profile');
    const questions=file ? [] : await store.questions();
    const notes=profile?await indexReference(store,profile,onProgress,onQueue):[];
    const answers=questions.length?await indexQuestions(store,questions,onQueue):[];
    const chunks=[...notes,...answers].map((chunk,id)=>({...chunk,id}));
    if(chunks.length) {
      const query=[post.title,post.body].filter(Boolean).join('\n').slice(0,7000);
      const [queryVector]=await embed(`search_query: ${query}`,onQueue);
      reference=chooseReference(chunks,query,queryVector,settings.contextChars);
    }
  }
  const persona=entry ? {name:entry.sheet.name,role:entry.sheet.role,voice:material.voice,preview} : null;
  const messages=buildMessages(post,reference.text,settings,learnedStyle,persona);
  if(previousReply) {
    if(!reviewsPostCompliance(previousReply)) messages.push({role:'assistant',content:previousReply});
    messages.push({role:'user',content:'Draft a new reply to the same post. Lead with a different angle on the subject and explain why it matters. Use a different opening and wording. Return only the new reply.'});
  }
  const check=text=>{
    const draft=validateReply(text,briefShowcase ? SHOWCASE_WORDS : undefined);
    if(reviewsPostCompliance(draft.reply)) {
      return {...draft,valid:false,error:moderationReviewError};
    }
    if(previousReply && draft.reply.replace(/\s+/g,' ')===previousReply.replace(/\s+/g,' ')) {
      return {...draft,valid:false,error:'The model repeated the previous draft.'};
    }
    if(misreadsPostTopic(post,draft.reply)) {
      return {...draft,valid:false,error:'The draft missed the topic of the Reddit post.'};
    }
    if(showcase && unsupportedShowcaseReply(post,draft.reply)) {
      return {...draft,valid:false,error:'The showcase draft repeated questions or claimed details the post did not provide.'};
    }
    if(technical && hasPersonalHistory(draft.reply)) {
      return {...draft,valid:false,error:'The model added a personal claim to the technical reply.'};
    }
    return draft;
  };
  const options={
    maxTokens:briefShowcase ? 125 : 550,
    onText:report ? text=>report({stage:'text',text}) : undefined,
    onQueue,
  };
  report?.({stage:'generating'});
  let output=await chat(messages,settings,options);
  report?.({stage:'checking'});
  let result=check(output);
  if(!result.valid) {
    const retry=[...messages];
    let correction;
    if(result.error===moderationReviewError) {
      correction='Start fresh. Choose one specific detail the author shared. State your view on it and explain why. Write as someone joining the conversation about that subject. Return only the reply.';
    } else if(showcase) {
      const length=briefShowcase ? `one paragraph of ${SHOWCASE_WORDS.min} to ${SHOWCASE_WORDS.max} words` : `30 to 300 words, aiming for ${settings.targetWords}`;
      correction=`Write ${length}. Give a specific take on the model or workflow and explain why. Ask at most one question. Do not claim to have used the model or seen the attachment, and do not suggest settings.`;
    } else if(technical) {
      correction=`Write a fresh reply of 30 to 300 words, aiming for ${settings.targetWords}. Use the subreddit and model context to identify the topic. Match what the post asks for and explain the reasoning behind your take. Omit personal history and credentials.`;
    } else {
      retry.push({role:'assistant',content:result.reply});
      correction=`Your previous draft was ${result.count} words. Rewrite it as a complete reply of 30 to 300 words, aiming for ${settings.targetWords}. Return only the reply.`;
    }
    retry.push({role:'user',content:correction});
    report?.({stage:'revising'});
    output=await chat(retry,settings,options);
    report?.({stage:'checking'});
    result=check(output);
  }
  if(!result.valid) {
    const offTopic=misreadsPostTopic(post,result.reply);
    const correction=offTopic || result.error===moderationReviewError || (technical && hasPersonalHistory(result.reply))?' Try generating a fresh draft.':' Try again or adjust the length slider.';
    throw new Error(result.error+correction);
  }
  reference={...reference,subreddit,community:post.community,learnedCount:learnedStyle?.count||0};
  if(entry)reference.persona=entry.sheet.name;
  if(file && !technical)reference.file=file.name;
  const profileName=entry ? entry.sheet.name : technical?'Technical advice':profile?.name||(reference.mode==='post-context'?'Post context':'Questions and answers');
  return {...result,reference,profile:{name:profileName,hash:profile?.hash||null},settings};
}
