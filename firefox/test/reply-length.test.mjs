import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fitReplyEnding,normalizeSettings,validateReply,wordCount} from '../extension/core.mjs';
import {generateReply} from '../extension/engine.mjs';

const sheet=JSON.parse(await readFile(new URL('../../profiles/harlan-moss.json',import.meta.url)));
const words=n=>Array(n).fill('detail').join(' ')+'.';
const emptyStore={get:async()=>null,questions:async()=>[]};

test('browser defaults, legacy targets and stored ranges normalize to inclusive bounds',()=>{
  const bounds=s=>normalizeSettings(s).replyLength;
  assert.deepEqual(bounds({}),{min:10,max:300});
  assert.deepEqual(bounds({targetWords:80}),{min:10,max:80});
  assert.deepEqual(bounds({targetWords:45,replyLength:{min:80,max:250}}),{min:80,max:250});
  assert.deepEqual(bounds({replyLength:{min:500,max:400}}),{min:300,max:300});
  assert.deepEqual(bounds({replyLength:{min:0,max:1}}),{min:1,max:1});
  assert.deepEqual(bounds({replyLength:{min:'',max:null}}),{min:10,max:300});
  assert.equal(validateReply(words(300),bounds({})).valid,true);
  assert.equal(validateReply(words(301),bounds({})).valid,false);
});

test('one range accepts both 10 and 80 words on a short thread, and 300 when detail is requested',async t=>{
  const sizes=[10,80,300],prompts=[];
  t.mock.method(globalThis,'fetch',async(url,request)=>{
    const payload=JSON.parse(request.body);prompts.push(payload.messages[0].content);
    return Response.json({message:{content:words(sizes[prompts.length-1])}});
  });
  const run=(title)=>generateReply(emptyStore,{title,comments:['nice idea','I agree','good answer']},{targetWords:300});
  assert.equal((await run('Would you keep it?')).count,10);
  assert.equal((await run('What happened?')).count,80);
  assert.equal((await run('Walk me through the details.')).count,300);
  assert.equal(prompts.length,3);
  for(const prompt of prompts)assert.match(prompt,/between 10 and 300 words/);
  assert.match(prompts[0],/quick reaction/);assert.match(prompts[2],/calls for detail/);
  assert.match(prompts[0],/Aim for 10 to 16 words/);
});

test('profile ranges apply to previews, public and technical replies, including repair prompts',async t=>{
  const requests=[];
  const isReview=payload=>payload.messages[0].content.startsWith('Check the factual grounding');
  const network=t.mock.method(globalThis,'fetch',async(url,request)=>{
    const payload=JSON.parse(request.body);
    if(isReview(payload))return Response.json({message:{content:'SUPPORTED'}});
    requests.push(payload);
    return Response.json({message:{content:words(requests.length===1?10:80)}});
  });
  const entry={sheet,off:[],replyLength:{min:80,max:90}};
  const defaults={replyLength:{min:10,max:30}};
  const run=(post,preview)=>generateReply(emptyStore,post,defaults,undefined,null,'',undefined,entry,preview);
  assert.equal((await run({title:'Is this a keeper?'},true)).count,80);
  assert.match(requests[1].messages.at(-1).content,/previous draft had 10 words.*at least 70 words/i);
  assert.equal((await run({title:'My Python script exits. What do I check?'},false)).count,80);
  assert.equal((await run({subreddit:'StableDiffusion',title:'Workflow included',media:'image'},false)).count,80);
  for(const {messages} of requests)assert.match(messages.at(-1).content,/between 80 and 90 words/);
  network.mock.mockImplementation(async(url,request)=>Response.json({message:{content:isReview(JSON.parse(request.body))?'SUPPORTED':words(15)}}));
  delete entry.replyLength;
  assert.equal((await run({title:'Would you keep it?'},false)).count,15);
  assert.deepEqual(defaults.replyLength,{min:10,max:30});
});

test('a complete sentence can finish a long draft, and an unfinished or too-short prefix is never returned',()=>{
  const first='This is where the walking route leaves the canal path.';
  assert.equal(wordCount(first),10);
  assert.equal(fitReplyEnding(first+' A final aside takes the draft over budget.',{min:10,max:10}),first);
  assert.equal(fitReplyEnding(words(12),{min:10,max:10}),words(12));
  assert.equal(fitReplyEnding('Good. '+words(12),{min:10,max:10}),'Good. '+words(12));
});

test('an exact range can use a checked ending after two model miscounts',async t=>{
  const requests=[],events=[];
  t.mock.method(globalThis,'fetch',async(url,request)=>{
    const payload=JSON.parse(request.body);requests.push(payload);
    const content=requests.length<3?words(278):['1. '+words(9),'2. '+words(22),'3. '+words(15)].join('\n');
    return Response.json({message:{content},done:true});
  });
  const result=await generateReply(emptyStore,{title:'Walk me through the book swap.'},{replyLength:{min:300,max:300}},undefined,null,'',e=>events.push(e));
  assert.equal(result.count,300);
  assert.match(requests.at(-1).messages.at(-1).content,/Each line should contain exactly 22 words/);
  assert.equal(events.filter(e=>e.stage==='text').at(-1).text,result.reply);
  assert.ok(!result.reply.includes('2. '));
});

test('a small word count adjustment preserves a sentence and leaves quoted wording alone',()=>{
  const sentence='I will keep the note inside the case for later.';
  assert.equal(fitReplyEnding(sentence,{min:9,max:9}),"I'll keep the note inside the case for later.");
  assert.equal(fitReplyEnding("I'll keep the note inside the case for later.",{min:10,max:10}),sentence);
  const quoted='The note said “I will keep it” on the inside.';
  assert.equal(fitReplyEnding(quoted,{min:9,max:9}),quoted);
});

test('numbered word slots can recover an exact short reply after free-text guesses miss',async t=>{
  let calls=0;
  const sentence='Keep the handwritten note tucked in with the track list.';
  const fields=Object.fromEntries(sentence.split(' ').map((word,i)=>[i+1,word]));
  t.mock.method(globalThis,'fetch',async(url,request)=>{
    calls++;
    const payload=JSON.parse(request.body);
    if(calls===4)assert.match(payload.messages.at(-1).content,/"10":""/);
    return Response.json({message:{content:calls===4?JSON.stringify(fields):words(9)}});
  });
  const result=await generateReply(emptyStore,{title:'Would you save the track list?'},{replyLength:{min:10,max:10}});
  assert.equal(result.reply,sentence);
  assert.equal(result.count,10);
  assert.equal(calls,4);
});
