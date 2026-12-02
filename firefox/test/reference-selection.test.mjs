import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareReference,generateReply} from '../extension/engine.mjs';
import {activeReference,emptyLibrary,IMPORTED_FILE,referenceIdentity} from '../extension/personas.mjs';

test('file mode indexes and sends only the imported material, and manual mode restores the saved context', async t=>{
  const passages=new Map(), requests=[];
  const store={
    referenceChunks:async hash=>[...passages.values()].filter(c=>c.hash===hash),
    saveChunks:async chunks=>{for(const c of chunks)passages.set(c.key,c);},
    get:()=>{throw Error('Imported mode read manual settings');},
    questions:()=>{throw Error('Imported mode read manual answers');},
  };
  const manual=await prepareReference(store,'# Garden\n\nMANUAL_NOTES about garden seedlings.',{name:'Manual reference'});
  const file=await prepareReference(store,'# Garden\n\nIMPORTED_NOTES about keeping a garden diary.',{name:'diary.md'});
  const library={...emptyLibrary(),file,active:IMPORTED_FILE};
  const post={title:'What do you enjoy about keeping a garden diary?'};
  const settings={always:'MANUAL_INSTRUCTIONS'};
  const sample='A garden diary gives you a place to write down small changes that are easy to forget. Looking back at a few weeks of notes can make a pattern much easier to notice.';
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const body=JSON.parse(options.body);requests.push(JSON.stringify(body));
    if(new URL(url).pathname==='/api/embed'){
      const count=Array.isArray(body.input)?body.input.length:1;
      return Response.json({embeddings:Array.from({length:count},()=>[1,0])});
    }
    return Response.json({message:{content:sample}});
  });
  const source=activeReference(library);
  const draft=await generateReply(store,post,settings,undefined,{count:7,account:'MANUAL_STYLE'},'',undefined,source);
  assert.equal(draft.reference.file,'diary.md');
  assert.equal(draft.reference.learnedCount,0);
  assert.match(requests.at(-1),/IMPORTED_NOTES/);
  assert.doesNotMatch(requests.join(' '),/MANUAL_/);
  assert.equal(referenceIdentity(source),'file:'+file.hash);
  assert.notEqual(referenceIdentity(source),referenceIdentity({file:{hash:'replacement'}}));
  const missing={file:{...file,hash:'missing'}};
  await assert.rejects(generateReply(store,post,settings,undefined,null,'',undefined,missing),/incomplete/);
  library.active=null;
  assert.equal(referenceIdentity(activeReference(library)),'personal');
  requests.length=0;
  store.get=async key=>key==='profile'?manual:null;
  store.questions=async()=>[{id:'1',question:'How do you label seedlings?',answer:'MANUAL_ANSWER with pencil.',vectorVersion:1,vectors:[[1,0]]}];
  await generateReply(store,post,settings,undefined,null,'',undefined,activeReference(library));
  assert.match(requests.at(-1),/MANUAL_NOTES/);
  assert.match(requests.at(-1),/MANUAL_ANSWER/);
  assert.match(requests.at(-1),/MANUAL_INSTRUCTIONS/);
  assert.doesNotMatch(requests.join(' '),/IMPORTED_NOTES/);
});
