import assert from 'node:assert/strict';
import test from 'node:test';
import {chat} from '../extension/ollama.mjs';

const settings={model:'test-local-model',creativity:0.7};
const encoder=new TextEncoder();
const record=value=>JSON.stringify(value)+'\n';

test('inline chat delivers draft chunks as they arrive and ignores thinking data', async t=>{
  let source;
  const stream=new ReadableStream({start(controller){source=controller;}});
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.ok(url.endsWith('/api/chat'));
    assert.equal(JSON.parse(options.body).stream,true);
    assert.equal(JSON.parse(options.body).think,false);
    return new Response(stream,{headers:{'content-type':'application/x-ndjson'}});
  });
  const pieces=[];
  let received;
  const first=new Promise(resolve=>{received=resolve;});
  const reply=chat([],settings,{onText:text=>{pieces.push(text);received();}});
  const data=encoder.encode(record({message:{thinking:'Internal notes'},done:false})+
    record({message:{content:'Try a café reference'},done:false}));
  // Break the same JSON record in the middle of a multibyte character.
  const split=data.indexOf(0xc3)+1;
  source.enqueue(data.slice(0,split));
  source.enqueue(data.slice(split));
  await first;
  assert.deepEqual(pieces,['Try a café reference']);
  source.enqueue(encoder.encode(JSON.stringify({message:{content:' and lock the camera.'},done:true})));
  source.close();
  assert.equal(await reply,'Try a café reference and lock the camera.');
  assert.deepEqual(pieces,['Try a café reference',' and lock the camera.']);
});

test('an unfinished stream never returns a draft for the comment box', async t=>{
  t.mock.method(globalThis,'fetch',async ()=>new Response(
    record({message:{content:'Partial draft'},done:false}),
    {headers:{'content-type':'application/x-ndjson'}}));
  await assert.rejects(chat([],settings,{onText:()=>{}}),/stopped before completing/);
});
