import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {asksForCharacterBackground,buildMessages} from '../extension/core.mjs';
import {generateReply} from '../extension/engine.mjs';
import {personaMaterial} from '../extension/personas.mjs';

const profiles=new URL('../../profiles/',import.meta.url);
const readProfile=async file=>JSON.parse(await readFile(new URL(file,profiles),'utf8'));
const harlan=await readProfile('harlan-moss.json');
const trackList={
  title:'My friend wrote the track list by hand for a playlist she sent me. Would you keep the note?',
  comments:["i'd keep it","yeah that's sweet","stick it in a book"],
};
const invented='I’d keep it. The pencil smudge at the edge shows she wrote it late at night.';
const grounded='I’d keep the note. Writing the track list by hand makes it part of the gift.';

function inference(t,answers,verdicts) {
  const writing=[],reviews=[];
  t.mock.method(globalThis,'fetch',async(url,request)=>{
    const payload=JSON.parse(request.body);
    const review=payload.messages[0].content.startsWith('Check the factual grounding');
    const calls=review?reviews:writing;
    const content=(review?verdicts:answers)[calls.length];
    assert.equal(typeof content,'string','unexpected additional inference');
    calls.push(payload);
    return Response.json({message:{content},done:true});
  });
  return {writing,reviews};
}

function run(post,{preview=false,settings={},previous='',report,entry={sheet:harlan,off:[]}}={}) {
  return generateReply({},post,settings,undefined,null,previous,report,entry,preview);
}

for(const preview of [false,true])test('handwritten playlist stays source-grounded in '+(preview?'Studio':'public drafts'),async t=>{
  const {writing,reviews}=inference(t,[invented,grounded],['SUPPORTED']);
  const events=[];
  const result=await run(trackList,{preview,previous:'The brass clasp is my favorite part of this.',report:e=>events.push(e)});
  assert.equal(result.reply,grounded);
  assert.deepEqual(result.reference.sections,[]);
  assert.equal(writing.length,2);
  for(const {messages} of writing) {
    const prompt=JSON.stringify(messages);
    assert.ok(prompt.includes(trackList.title));
    assert.ok(prompt.includes('stick it in a book'));
    assert.ok(!/pencil smudge|late at night|brass clasp|blue patch by the hinge|SELECTED FICTIONAL MATERIAL/i.test(prompt));
    assert.ok(prompt.includes(harlan.personality[0].voice ?? harlan.personality[0].text));
    assert.match(messages.at(-1).content,/between 10 and 300 words/);
  }
  assert.equal(reviews.length,1);
  for(const [i,{messages,stream,options}] of reviews.entries()) {
    assert.equal(messages.length,2);
    assert.equal(stream,false);
    assert.equal(options.temperature,0);
    assert.ok(options.num_predict<=16);
    const evidence=JSON.parse(messages[1].content);
    assert.equal(evidence.post.title,trackList.title);
    assert.deepEqual(evidence.post.comments,trackList.comments);
    assert.equal(evidence.reply,grounded);
    assert.ok(!/Harlan Moss|blue patch by the hinge|brass clasp/i.test(JSON.stringify(messages)));
  }
  const streamed=events.filter(e=>e.stage==='text').map(e=>e.text);
  assert.ok(streamed.includes(grounded));
  assert.ok(!streamed.some(text=>text.includes('SUPPORTED')));
});

test('an unrelated detail from a persona sample is retried on a book swap',async t=>{
  const borrowed='You can tell just from that blue patch by the hinge that the swap worked.';
  const fresh='I’d bring one book you love and give someone else first pick.';
  const {writing,reviews}=inference(t,[borrowed,fresh],['SUPPORTED']);
  const result=await run({title:'How would you start a book swap?'},{preview:true});
  assert.equal(result.reply,fresh);
  assert.equal(reviews.length,1);
  assert.ok(writing.every(call=>!JSON.stringify(call.messages).includes('blue patch by the hinge')));
});

test('a supplied physical detail, a correctly attributed suggestion and an explicit hypothetical survive',async t=>{
  const replies=[
    'I’d keep it with the pencil smudge at the edge just as you described.',
    'That suggestion about putting the note in a book sounds good to me.',
    'If the writing ever starts to fade, you could take a photo for another copy.',
  ];
  const {reviews,writing}=inference(t,replies,['SUPPORTED','SUPPORTED','SUPPORTED']);
  for(const [i,reply] of replies.entries()) {
    const post=i===0?{...trackList,body:'There is a pencil smudge at the edge.'}:trackList;
    const result=await run(post,{preview:i===2});
    assert.equal(result.reply,reply);
    const prompt=reviews[i].messages;
    assert.equal(JSON.parse(prompt[1].content).post.body,post.body ?? '');
    assert.match(prompt[0].content,/hypothetical options or suggestions/);
    assert.match(prompt[0].content,/correctly attributed comment/);
  }
  assert.equal(writing.length,3);
});

test('invented marks, colors and speculative causes are revised while supplied details remain usable',async t=>{
  const supplied={...trackList,body:'There is a pencil smudge at the edge.'};
  const guess='I’d keep it—the smudge hints at trembling, maybe from excitement.';
  const color='I’d keep the blue note because handwritten lists feel personal.';
  const {writing,reviews}=inference(t,[guess,grounded,color,grounded],['SUPPORTED','SUPPORTED']);
  assert.equal((await run(supplied)).reply,grounded);
  assert.equal((await run(trackList)).reply,grounded);
  assert.equal(writing.length,4);
  assert.equal(reviews.length,2);
});

test('a proposed event is not presented as something the character observed',async t=>{
  const imagined='What I noticed is how quiet it feels when people actually take a book and leave.';
  const fresh='I’d set up a table and invite neighbors to leave or take a book.';
  const {writing}=inference(t,[imagined,fresh],['SUPPORTED']);
  assert.equal((await run({title:'How would you run a book swap?'})).reply,fresh);
  assert.equal(writing.length,2);
});

test('an unstated mood is not attributed to the post',async t=>{
  const inferred='I notice the quiet in your post, and I would keep the swap simple.';
  const fresh='I’d set up a table and invite neighbors to leave or take a book.';
  const {writing}=inference(t,[inferred,fresh],['SUPPORTED']);
  assert.equal((await run({title:'How would you run a book swap?'})).reply,fresh);
  assert.equal(writing.length,2);
});

test('the writer does not claim to know unreported thoughts or feelings',async t=>{
  const inventedThought='I’d keep the note. The handwriting shows how she felt about each song.';
  const {writing}=inference(t,[inventedThought,grounded],['SUPPORTED']);
  assert.equal((await run(trackList)).reply,grounded);
  assert.equal(writing.length,2);
});

for(const verdict of ['UNSUPPORTED','UNCERTAIN','It is probably supported.'])test('two '+verdict+' verdicts end cleanly without returning an unchecked draft',async t=>{
  const unsupported='I’d keep it. Her cousin chose the first song while they were traveling.';
  const {writing,reviews}=inference(t,[unsupported,unsupported],[verdict,verdict]);
  await assert.rejects(run(trackList),verdict==='UNSUPPORTED'?/sources do not support/:/could not confirm/);
  assert.equal(writing.length,2);
  assert.equal(reviews.length,2);
});

test('the source checker accepts a leading verdict followed by an explanation',async t=>{
  inference(t,[grounded],['SUPPORTED\n\nTHE REPLY ONLY DISCUSSES THE HANDWRITTEN LIST.']);
  assert.equal((await run(trackList)).reply,grounded);
});

test('conflicting source-check verdicts remain uncertain',async t=>{
  inference(t,[grounded,grounded],['SUPPORTED\nUNSUPPORTED','SUPPORTED\nUNSUPPORTED']);
  await assert.rejects(run(trackList),/could not confirm/);
});

test('a detail introduced by an exact-length repair gets reviewed before delivery',async t=>{
  const short='One two three four five six seven eight nine.';
  const bad='I’d keep this list, which her cousin wrote during lunch.';
  const fixed='Keep the handwritten list with the music she gave you.';
  const {writing,reviews}=inference(t,[short,short,bad,fixed],['UNSUPPORTED','SUPPORTED']);
  const result=await run(trackList,{settings:{replyLength:{min:10,max:10}}});
  assert.equal(result.count,10);
  assert.equal(result.reply,fixed);
  assert.deepEqual(reviews.map(x=>JSON.parse(x.messages[1].content).reply),[bad,fixed]);
  assert.match(writing[2].messages.at(-1).content,/exactly 10 words/);
  assert.ok(!JSON.stringify(writing[3].messages).includes('pencil smudge'));
});

test('all catalog voices retain their enabled guidance while their examples and memories stay out of ordinary drafts',async()=>{
  const listing=await readProfile('catalog.json');
  assert.equal(listing.profiles.length,30);
  for(const {id} of listing.profiles) {
    const sheet=await readProfile(id+'.json');
    const material=personaMaterial({sheet,off:[]});
    const messages=buildMessages(trackList,'PRIVATE MEMORY SENTINEL',{},null,{...material,name:sheet.name,role:sheet.role});
    for(const rule of material.voice)assert.ok(messages[0].content.includes(rule),id);
    for(const example of material.examples)assert.ok(!messages.some(m=>m.content.includes(example)),id);
    assert.ok(!messages.some(m=>m.content.includes('PRIVATE MEMORY SENTINEL')),id);
  }
});

test('ordinary pasted posts use author facts and direct private questions can call for saved background',()=>{
  assert.equal(asksForCharacterBackground({title:trackList.title}),false);
  assert.equal(asksForCharacterBackground({title:'A childhood memory of mine made me want to keep a note. Would you?'}),false);
  assert.equal(asksForCharacterBackground({title:'Tell me about your childhood.'}),true);
  assert.equal(asksForCharacterBackground({title:'What is a childhood memory that stayed with you?'}),true);
  assert.equal(asksForCharacterBackground({title:'What childhood memory stayed with you?'}),true);
  assert.equal(asksForCharacterBackground({title:'What is a memory leak in PHP?'}),false);
  assert.equal(asksForCharacterBackground({title:'Tell me a story from your childhood.'}),true);
});
