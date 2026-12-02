import test from 'node:test';
import assert from 'node:assert/strict';
import {publicInference,publicSelected,selectPublic,selectLocalOllama,awaitDesktopSelection,shareUsageAccount} from '../extension/public-queue.mjs';
import {embed} from '../extension/ollama.mjs';

function browserState(t) {
  const values = {};
  const local = {
    get: async keys => Object.fromEntries([].concat(keys).map(key=>[key,values[key]])),
    set: async data => Object.assign(values,data),
    remove: async key => { delete values[key]; },
  };
  const keep = (object,key,value) => {
    const previous = Object.getOwnPropertyDescriptor(object,key);
    Object.defineProperty(object,key,{configurable:true,value});
    t.after(()=>{ if(previous) Object.defineProperty(object,key,previous); else delete object[key]; });
  };
  keep(globalThis,'browser',{storage:{local}});
  keep(globalThis,'navigator',{locks:{request:async (_key,fn)=>fn()}});
  return {keep};
}

test('keeps a working route until setup succeeds, including after reopening', async t=>{
  browserState(t);
  assert.equal(await publicSelected(),false);
  await selectPublic(true);
  await awaitDesktopSelection('cloud');
  assert.equal(await publicSelected({mode:'local',job:{state:'running'}}),true);
  assert.equal(await publicSelected({mode:'local',job:{state:'error'}}),true);
  await awaitDesktopSelection('cloud');
  assert.equal(await publicSelected({mode:'cloud',job:{state:'done'}}),false);
  assert.equal(await publicSelected(),false);
});

test('retries submission with the same ID and streams by cursor exactly once', async t=>{
  const {keep} = browserState(t);
  const calls = [], positions = [], pieces = [];
  const stages = [
    {state:'queued',position:2,etaSeconds:4,waitSeconds:0,cursor:0,packets:[]},
    {state:'running',cursor:1,packets:[{text:'A'}]},
    {state:'done',cursor:2,packets:[{text:'B'}]},
  ];
  keep(globalThis,'fetch',async (url,opts)=>{
    calls.push({url,opts});
    if (calls.length===1) throw new TypeError('Connection interrupted');
    return Response.json({id:'test-ticket',...stages.shift()});
  });
  const result=await publicInference({action:'chat'},p=>pieces.push(p),q=>positions.push(q.position));
  assert.deepEqual(positions,[2]);
  assert.deepEqual(pieces,['A','B']);
  assert.equal(result,'AB');
  assert.equal(calls[0].opts.body,calls[1].opts.body);
  assert.deepEqual(calls.slice(2).map(c=>new URL(c.url).search),['?after=0','?after=1']);
  assert.match(calls[0].opts.headers.Authorization,/^Bearer mv1\.[a-f0-9]{64}$/);
  assert.equal(new Set(calls.map(c=>c.opts.headers.Authorization)).size,1);
});

test('a known offline response is surfaced without retrying', async t=>{
  const {keep} = browserState(t);
  let count=0;
  keep(globalThis,'fetch',async ()=>{count++; return Response.json({error:'GPUs are offline'},{status:503});});
  await assert.rejects(publicInference({action:'embed',input:['one']}),/GPUs are offline/);
  assert.equal(count,1);
});

test('a Reddit handle accompanies only explicitly opted-in operations for the matching current account',async t=>{
  const {keep}=browserState(t), sent=[];
  let signedIn='ExampleUser', checks=0;
  browser.tabs={query:async()=>[{id:12,active:true}]};
  browser.scripting={executeScript:async()=>{checks++;return [{result:{name:signedIn}}];}};
  keep(globalThis,'fetch',async(url,opts)=>{
    assert.equal(new URL(url).pathname,'/myvoice/v1/jobs');
    sent.push(JSON.parse(opts.body));
    return Response.json({id:'test',state:'done',cursor:0,packets:[]});
  });
  const draft=()=>publicInference({action:'chat'});
  await draft();
  assert.equal(checks,0);
  await shareUsageAccount(true);
  await draft();
  signedIn='AnotherUser'; await draft();
  await shareUsageAccount(false);
  signedIn='ExampleUser'; await draft();
  assert.deepEqual(sent.map(x=>x.redditUsername),[undefined,'ExampleUser',undefined,undefined]);
});

test('an existing Ollama installation works without the optional native helper', async t=>{
  const {keep} = browserState(t);
  let probes = 0, embeddings = 0;
  browser.runtime = {
    connectNative() { throw Error('unexpected native inference'); },
    async sendNativeMessage() { probes++; throw Error('Specified native messaging host not found.'); }
  };
  keep(globalThis,'fetch',async url=>{
    assert.equal(url,'http://127.0.0.1:11434/api/embed');
    embeddings++;
    return Response.json({embeddings:[[1,0]]});
  });
  assert.deepEqual(await embed(['sample']),[[1,0]]);
  await selectLocalOllama();
  assert.deepEqual(await embed(['edited sample']),[[1,0]]);
  assert.equal(probes,1);
  assert.equal(embeddings,2);
});

test('a failed explicitly selected desktop does not submit the text to another route', async t=>{
  const {keep} = browserState(t);
  browser.runtime = {connectNative() { throw Error('Desktop unavailable'); }};
  await selectPublic(false);
  let remoteCalls=0;
  keep(globalThis,'fetch',async()=>{ remoteCalls++; throw Error('Unexpected network request'); });
  await assert.rejects(embed(['private sample']),/Desktop unavailable/);
  assert.equal(remoteCalls,0);
});
