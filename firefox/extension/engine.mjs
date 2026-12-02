import {chunkReference,chunkAnswer,chooseReference,chooseCharacterMemories,characterPortraitPassages,requestedFullMemory,wordCount,normalizeSettings,normalizeReplyLength,buildMessages,cleanThreadComments,replyLengthGuide,completeReplyPrefix,fitReplyEnding,validateReply,isTechnicalPost,isImageShowcase,hasPersonalHistory,misreadsPostTopic,unsupportedShowcaseReply} from './core.mjs';
import {threadWritingStyle} from './comment-style.mjs';
import {embed,chat} from './ollama.mjs';
import {blocksAiComments,subredditName} from './community.mjs';
import {personaMaterial} from './personas.mjs';

const moderationReviewError='The draft assessed the post’s flair or rule compliance.';
const copiedExampleError='The draft copied a writing example.';
const inventedExperienceError='The character claimed a personal experience in a public draft.';

async function writeCountedEnding(messages,settings,passage,count,onQueue) {
  const positions=Array.from({length:count},(_,i)=>String(i+1));
  const fields=Object.fromEntries(positions.map(key=>[key,'']));
  const instructions='For this editing step, return one JSON object. First compose one complete, natural sentence answering the author. Put one word in each numbered field. The last field should finish the thought, with punctuation attached to its word.';
  const request=passage
    ? 'Write a final sentence that follows this passage without repeating it:\n'+passage
    : 'Write a short, complete answer to the original post in the same voice.';
  const formatted=[{...messages[0],content:messages[0].content+'\n\n'+instructions},...messages.slice(1),
    {role:'user',content:request+' Fill every field in this object. Return only the filled object.\n'+JSON.stringify(fields)}];
  const output=await chat(formatted,settings,{maxTokens:count*10+80,onQueue});
  const start=output.indexOf('{'),end=output.lastIndexOf('}');
  if(start<0 || end<=start)return '';
  let value;
  try {value=JSON.parse(output.slice(start,end+1));}catch{return '';}
  if(!value || Object.keys(value).length!==count)return '';
  const words=positions.map(key=>typeof value[key]==='string'?value[key].trim():'');
  if(!words.every(word=>/^\S{1,64}$/u.test(word) && /[\p{L}\p{N}]/u.test(word)))return '';
  return words.join(' ');
}

function passageForEnding(reply,maximum) {
  if(maximum<=24 || reply.includes('```'))return '';
  const budget=maximum-8;
  return wordCount(reply)<=budget?reply:completeReplyPrefix(reply,1,budget);
}

function appendEnding(passage,ending) {
  if(!passage)return ending;
  const separator=/[.!?…][”’"')\]]*$/u.test(passage)?' ':'\n\n';
  return passage+separator+ending;
}

function unfinishedEnding(text) {
  const line=text.trim();
  if(line.endsWith('?') || wordCount(line)<3)return false;
  return /\b(?:a|an|the|and|because|where|which|whose|unless|whether|although|such as|in order to|so that|if (?:i|you|we|it))[,.;:!…“”"']*$/iu.test(line);
}

function claimsAnExperience(text) {
  // In public a fictional voice can have an opinion, but cannot vouch for
  // something the account holder supposedly did. Suggestions such as "I'd try"
  // and judgments such as "I like the second one" remain available.
  const habits=text.matchAll(/\b(?:i|we)\s+(?:still|always|usually|once|just|personally)\s+([a-z]+)\b/gi);
  for(const [,verb] of habits) {
    if(!/^(?:think|wonder|like|love|prefer|wish|hope|mean|doubt|agree|want|would|might|find|feel|can|don|can't)$/i.test(verb))return true;
  }
  return /\b(?:i|we)(?:['’]ve| have)?\s+(?:(?:actually|also|used to)\s+)*(?:use[ds]?|keep|kept|tried|tested|saw|seen|owned?|bought|spent|started|planted|marked|mark|wrote|write|grew|lost|worked|switched|remember|learned|label|labelled|labeled|made|did|put|got|had)\b/i.test(text)
    || /\b(?:last (?:week|year|month|night)|years ago|back when)\b[^.!?\n]{0,65}\b(?:i|we)\b/i.test(text);
}

function copiesExample(reply,examples,minimum=5,windowSize=8) {
  const words=text=>text.toLowerCase().replaceAll('’',"'").match(/[\p{L}\p{N}']+/gu) ?? [];
  const draft=' '+words(reply).join(' ')+' ';
  return examples.some(example=>{
    const sample=words(example);
    const length=Math.min(windowSize,sample.length);
    return length>=minimum && sample.some((_,i)=>i+length<=sample.length && draft.includes(' '+sample.slice(i,i+length).join(' ')+' '));
  });
}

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
  report?.({stage:'assembling'});
  const settings=normalizeSettings(rawSettings);
  const comments=cleanThreadComments(post.comments);
  const thread=threadWritingStyle(comments);
  const entry=source?.sheet ? source : null;
  if(entry?.replyLength)settings.replyLength=normalizeReplyLength(entry.replyLength);
  const limits=settings.replyLength;
  const lengthGuide=replyLengthGuide(post,limits,thread);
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
    const scene = preview && entry.sheet.schema >= 2 && requestedFullMemory(material.sections,query);
    if (scene) return {
      reply:scene.text, count:wordCount(scene.text),valid:true,error:'',
      reference:{mode:'full-memory',persona:entry.sheet.name,sections:[scene]},
      profile:{name:entry.sheet.name,hash:null},settings,
    };
    reference=chooseCharacterMemories(material.sections,query,settings.contextChars);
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
  const portraits=entry && !technical ? characterPortraitPassages(material.portraits,[post.title,post.body].filter(Boolean).join('\n'),preview) : [];
  const persona=entry ? {name:entry.sheet.name,role:entry.sheet.role,voice:material.voice,examples:material.examples,portraits,preview} : null;
  const messages=buildMessages(post,reference.text,settings,learnedStyle,persona,thread);
  const editingMessages=entry && !preview ? [
    {role:'system',content:['You are editing a public Reddit comment. Express a preference or give the author a concrete suggestion. Use the actual post as your only source of facts. Treat possible actions as suggestions. Leave the writer’s history out. Apply these writing habits to the topic the author actually raised.',...material.voice,thread?.guide].filter(Boolean).join(' ')},
    {role:'user',content:'Original post: '+JSON.stringify({subreddit,title:post.title,body:String(post.body||'').slice(0,12000)})+'\n'+lengthGuide},
  ] : messages;
  if(previousReply) {
    if(!reviewsPostCompliance(previousReply)) messages.push({role:'assistant',content:previousReply});
    messages.push({role:'user',content:'Try another reply in the same voice. Pick a different detail or answer the question more directly. Return only the new comment.'});
  }
  const check=text=>{
    const draft=validateReply(fitReplyEnding(text,limits),limits);
    if((material && copiesExample(draft.reply,material.examples)) || copiesExample(draft.reply,comments,12,14)) {
      return {...draft,valid:false,error:copiedExampleError};
    }
    if(entry && !preview && (claimsAnExperience(draft.reply) || hasPersonalHistory(draft.reply))) {
      return {...draft,valid:false,error:inventedExperienceError};
    }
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
    maxTokens:Math.min(1024,Math.ceil(limits.max*2.6)+48),
    onText:report ? text=>report({stage:'text',text}) : undefined,
    onQueue,
  };
  report?.({stage:'generating'});
  let output=await chat(messages,settings,options);
  report?.({stage:'checking'});
  let result=check(output);
  if(!result.valid) {
    const retry=[...([inventedExperienceError,copiedExampleError].includes(result.error)?editingMessages:messages)];
    let correction;
    if(result.error===inventedExperienceError) {
      correction='Give the author a preference or a suggestion. An open choice stays open until the author decides. Leave your own past, possessions and habits out entirely. Use fresh words in the sample’s rhythm.';
    } else if(result.error===copiedExampleError) {
      correction='Start fresh with the post itself. Use new wording. Leave the sample replies and thread quotations out of your comment.';
    } else if(result.error===moderationReviewError) {
      correction='Start fresh. Choose one specific detail the author shared. State your view on it and explain why if useful. Write directly to the person who posted. Return only the reply.';
    } else if(showcase) {
      correction='React to one part of the reported workflow. Ask at most one question. Do not claim to have used the model or seen the attachment, and do not suggest settings.';
    } else if(technical) {
      correction='Write a fresh answer to the question in the selected voice. Use the subreddit to identify the topic. Omit personal history and credentials.';
    } else {
      retry.push({role:'assistant',content:result.reply});
      correction='Give a fresh, complete reply in the same voice. Return only the comment.';
    }
    if(result.count<limits.min)correction+=` The previous draft had ${result.count} words. Add at least ${limits.min-result.count} words with useful detail from this post.`;
    if(result.count>limits.max)correction+=` The previous draft had ${result.count} words. Remove at least ${result.count-limits.max} words and finish the thought.`;
    correction+=' '+lengthGuide;
    if(retry.at(-1).role==='user')retry[retry.length-1]={role:'user',content:retry.at(-1).content+'\n\n'+correction};
    else retry.push({role:'user',content:correction});
    report?.({stage:'revising'});
    output=await chat(retry,settings,options);
    report?.({stage:'checking'});
    result=check(output);
  }
  if(!result.valid && entry && !preview && [inventedExperienceError,copiedExampleError].includes(result.error)) {
    const revision=[
      {role:'system',content:'Edit a public Reddit reply. Speak directly to the author as “you”. Use their actual details, and frame new details as options they could try. Keep any personal history out of the reply.'},
      {role:'user',content:'Post: '+JSON.stringify({title:post.title,body:String(post.body||'').slice(0,12000),subreddit})+
        '\nVoice: '+material.voice.join(' ')+'\nAnswer the question with a concrete preference or suggestion. '+lengthGuide},
    ];
    report?.({stage:'revising'});
    output=await chat(revision,settings,options);
    report?.({stage:'checking'});
    result=check(output);
  }
  if(!result.valid && result.reply && result.error===validateReply(result.reply,limits).error) {
    // With a narrow range a whole-reply rewrite can miss by just a few words.
    // Keep complete sentences and let the writer supply a measured ending.
    const prefix=passageForEnding(result.reply,limits.max);
    let bestPrefix=prefix;
    const kept=wordCount(prefix);
    const remaining={min:Math.max(1,limits.min-kept),max:limits.max-kept};
    const target=Math.round((remaining.min+remaining.max)/2);
    const alternatives=remaining.max<=65;
    const form=prefix?'an ending that adds a useful detail and follows the supplied passage':'a complete answer to the original post';
    const amount=remaining.min===remaining.max?`exactly ${target} words`:`${remaining.min} to ${remaining.max} words`;
    const request=alternatives
      ? `Write five different options for ${form}. Put each option on a separate line. Each line should contain ${amount}. Return just the five unlabeled lines.`
      : `Write ${form} in ${amount}. Return only the new text.`;
    const last=prefix?'The following part is already written. Continue from it without repeating it:\n'+prefix:'The previous reply missed the word count.';
    report?.({stage:'revising'});
    const endings=await chat([...editingMessages,{role:'assistant',content:result.reply},{role:'user',content:last+'\n\n'+request}],settings,
      {maxTokens:Math.min(1024,Math.ceil(target*2.6)*(alternatives?5:1)+96),onQueue});
    const choices=alternatives?endings.split(/\n+/u):[endings];
    for(const line of choices) {
      const clean=line.trim().replace(/^(?:[-*•]|\d{1,2}[.)])\s+/u,'');
      if(!clean || /^(?:here are|option [a-z\d]+[:.)])/i.test(clean))continue;
      const ending=fitReplyEnding(clean,remaining);
      if(unfinishedEnding(ending))continue;
      const combined=appendEnding(prefix,ending);
      const candidate=check(combined);
      if(candidate.valid) {
        result=candidate;
        report?.({stage:'text',text:result.reply});
        break;
      }
      if(candidate.error===validateReply(candidate.reply,limits).error) {
        const passage=passageForEnding(candidate.reply,limits.max);
        if(wordCount(passage)>wordCount(bestPrefix))bestPrefix=passage;
      }
    }
    const wordsLeft=Math.round((limits.min+limits.max)/2)-wordCount(bestPrefix);
    if(!result.valid && wordsLeft>0 && wordsLeft<=85 && limits.max-limits.min<8) {
      const ending=await writeCountedEnding(editingMessages,settings,bestPrefix,wordsLeft,onQueue);
      if(ending && !unfinishedEnding(ending)) {
        const candidate=check(appendEnding(bestPrefix,ending));
        if(candidate.valid) {
          result=candidate;
          report?.({stage:'text',text:result.reply});
        }
      }
    }
    report?.({stage:'checking'});
  }
  if(!result.valid) {
    const offTopic=misreadsPostTopic(post,result.reply);
    const correction=offTopic || [moderationReviewError,copiedExampleError,inventedExperienceError].includes(result.error) || (technical && hasPersonalHistory(result.reply))?' Try generating a fresh draft.':' Try again or change the desired reply length.';
    throw new Error(result.error+correction);
  }
  reference={...reference,subreddit,community:post.community,learnedCount:learnedStyle?.count||0,threadStyleCount:thread?.count||0};
  if(entry) { reference.persona=entry.sheet.name;reference.portraits=portraits.map(p=>p.label); }
  if(file && !technical)reference.file=file.name;
  const profileName=entry ? entry.sheet.name : technical?'Technical advice':profile?.name||(reference.mode==='post-context'?'Post context':'Questions and answers');
  return {...result,reference,profile:{name:profileName,hash:profile?.hash||null},settings};
}
