import test from 'node:test';
import assert from 'node:assert/strict';
import {chunkAnswer,chooseReference} from '../extension/core.mjs';
import {generateReply,indexQuestions} from '../extension/engine.mjs';

test('an empty reference drafts from the post without invoking embeddings',async t=>{
  const reply='I think a good neighbor makes small, regular efforts to be approachable. A friendly hello or sharing useful local information gives newcomers an easy way to ask for help when they need it.';
  const chat=t.mock.method(globalThis,'fetch',async(url,request)=>{
    assert.equal(new URL(url).pathname,'/api/chat');
    const {messages}=JSON.parse(request.body);
    assert.match(messages[0].content,/opinions tied to the topic/);
    assert.match(messages[0].content,/Use plain language/);
    assert.doesNotMatch(messages[0].content,/RELEVANT NOTES FROM THE USER/);
    assert.match(messages[1].content,/good neighbor/);
    return Response.json({message:{content:reply}});
  });
  const store={get:async()=>null,questions:async()=>[]};
  const result=await generateReply(store,{title:'What makes a good neighbor?'},{always:'Use plain language.'});
  assert.equal(chat.mock.callCount(),1);
  assert.equal(result.reply,reply);
  assert.equal(result.reference.mode,'post-context');
  assert.deepEqual(result.reference.sections,[]);
});

test('long answers remain searchable in passages that fit the smallest reference budget',()=>{
  const answer='First part of my answer. '.repeat(100)+'Unique closing detail.';
  const parts=chunkAnswer(answer);
  assert.ok(parts.length>1);
  assert.ok(parts.every(part=>part.length<=1200));
  assert.ok(parts[0].includes('First part'));
  assert.ok(parts.at(-1).includes('Unique closing detail'));
  const chosen=chooseReference([{id:0,heading:'Question: '+'Q'.repeat(300),text:'My answer: '+parts[0],vector:[1,0]}],'question',[1,0],2000);
  assert.match(chosen.text,/First part/);
});

test('question embeddings are cached and stale edits are not written back',async t=>{
  let current=[{id:'one',question:'What is my hobby?',answer:'I enjoy astronomy.'}];
  let requests=0;
  const store={
    updateQuestions:async fn=>fn(current),
  };
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  globalThis.fetch=async(url,options)=>{
    requests++;
    const input=JSON.parse(options.body).input;
    return {ok:true,json:async()=>({embeddings:input.map(()=>[1,0])})};
  };
  let chunks=await indexQuestions(store,structuredClone(current));
  assert.equal(requests,1);
  assert.match(chunks[0].text,/astronomy/);
  assert.equal(current[0].vectorVersion,1);
  chunks=await indexQuestions(store,structuredClone(current));
  assert.equal(requests,1,'unchanged answers should reuse their vectors');
  assert.deepEqual(chunks[0].vector,[1,0]);
  delete current[0].vectors;
  const stale=structuredClone(current);
  globalThis.fetch=async(url,options)=>{
    current[0].answer='I enjoy gardening.';
    const input=JSON.parse(options.body).input;
    return {ok:true,json:async()=>({embeddings:input.map(()=>[1,0])})};
  };
  await assert.rejects(indexQuestions(store,stale),/questions changed/);
  assert.equal(current[0].answer,'I enjoy gardening.');
  assert.equal(current[0].vectors,undefined);
});
