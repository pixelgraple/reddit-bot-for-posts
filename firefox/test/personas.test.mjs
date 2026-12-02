import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {catalog} from '../../profiles/build-index.mjs';
import {activeEntry, downloadSheet, emptyLibrary, enabledRows, exportSheet, fetchCatalog, installSheet,
  personaMaterial, PROFILE_SOURCE, refreshInstalledSheets, setActive, setChoices, validateSheet} from '../extension/personas.mjs';
import {chooseCharacterMemories,characterPortraitPassages} from '../extension/core.mjs';
import {generateReply} from '../extension/engine.mjs';

const folder = new URL('../../profiles/', import.meta.url);
const bytes = file => readFile(new URL(file,folder));
const listing = JSON.parse(await bytes('catalog.json'));
const sheets = await Promise.all(listing.profiles.map(async p => validateSheet(JSON.parse(await bytes(p.id+'.json')))));
const sample = sheets.find(p=>p.id==='mara-bell');
const isGroundingReview=messages=>messages[0].content.startsWith('Check the factual grounding');

test('the release catalog matches all 30 sheets, their hashes and 720 unique memories', async () => {
  assert.deepEqual(await catalog(), listing);
  assert.equal(sheets.length,30);
  assert.equal(new Set(sheets.map(p=>p.name)).size,30);
  const roles = new Set(sheets.map(p=>p.role.toLowerCase()));
  for (const role of ['farmer','family doctor','school office worker','cps worker','lawyer','gamer boy','gamer girl','e-girl','pastor','diesel truck driver','mechanic','carpenter','dentist']) assert.ok(roles.has(role),role);
  const all = new Set();
  const segmenter = new Intl.Segmenter('en',{granularity:'sentence'});
  const sentences = text => [...segmenter.segment(text)].filter(s=>s.segment.trim()).length;
  for (const p of sheets) {
    assert.ok(p.personality.every(trait=>sentences(trait.text)>=12 && trait.text.includes('\n\n') && trait.voice!==trait.text),p.name);
    assert.ok(p.life.every(entry=>sentences(entry.text)>=5),p.name);
    assert.ok(p.typing.every(row=>typeof row.example==='string' && row.example.length>=12 && row.example.length<=240));
    assert.deepEqual([...new Set(p.childhood.map(m=>m.age))].sort((a,b)=>a-b),[4,5,6,7,8,9,10,11,12],p.name);
    for (const m of [...p.childhood,...p.adult]) {
      assert.ok(sentences(m.text)>=21 && m.text.split(/\s+/).length>=155,p.name+' age '+m.age+' needs a full scene');
      assert.ok(m.text.split(/\n\s*\n/).length>=3 && m.summary!==m.text,p.name);
      const normalized = m.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
      assert.ok(!all.has(normalized),p.name+' contains a repeated memory');
      all.add(normalized);
    }
  }
  assert.equal(all.size,720);
});

test('older downloaded sheets upgrade in place while concurrent facet changes and removals survive', async t=>{
  const library=emptyLibrary(), other=sheets.find(p=>p.id==='harlan-moss');
  const old=sheet=>{
    const copy=structuredClone(sheet);copy.schema=1;
    for(const group of ['personality','life','childhood','adult']) for(const row of copy[group]) {
      row.text=row.summary;delete row.summary;delete row.voice;
    }
    for(const row of copy.typing)delete row.example;
    return copy;
  };
  const store={get:async()=>library,updateLibrary:async fn=>fn(library)};
  const network=t.mock.method(globalThis,'fetch',async url=>new Response(await bytes(url.slice(PROFILE_SOURCE.length))));
  await refreshInstalledSheets(store);
  assert.equal(network.mock.callCount(),0);
  installSheet(library,old(sample));installSheet(library,old(other));setActive(library,sample.id,true);
  setChoices(library,sample.id,'typing',[0],false);
  const off=library.items[sample.id].off.slice();
  store.updateLibrary=async fn=>{delete library.items[other.id];setChoices(library,sample.id,'childhood',[6],false);return fn(library);};
  assert.equal(await refreshInstalledSheets(store),true);
  assert.equal(library.active,sample.id);assert.deepEqual(library.items[sample.id].off,[...off,'childhood:6']);
  assert.equal(library.items[other.id],undefined);
  assert.equal(library.items[sample.id].sheet.adult[4].text,sample.adult[4].text);
  assert.deepEqual(personaMaterial(library.items[sample.id]).examples,[sample.typing[1].example]);
  const count=network.mock.callCount();
  await refreshInstalledSheets(store);
  assert.equal(network.mock.callCount(),count);
});

test('an interrupted update leaves the old sheet readable and a later update keeps a selected personal file',async t=>{
  const library=emptyLibrary(), legacy=structuredClone(sample);legacy.schema=1;
  library.items[legacy.id]={sheet:legacy,off:['adult:2']};
  library.active='@file';library.file={hash:'user-file'};
  const store={get:async()=>library,updateLibrary:async fn=>fn(library)};
  let offline=true;
  t.mock.method(globalThis,'fetch',async url=>url.endsWith('catalog.json') || !offline ?
    new Response(await bytes(url.slice(PROFILE_SOURCE.length))) : new Response(null,{status:503}));
  await assert.rejects(refreshInstalledSheets(store),/503/);
  assert.equal(library.items[legacy.id].sheet,legacy);
  offline=false;
  assert.equal(await refreshInstalledSheets(store),true);
  assert.equal(library.active,'@file');assert.equal(library.file.hash,'user-file');
  assert.deepEqual(library.items[legacy.id].off,['adult:2']);
});

test('a full memory stays available for a matching age and a tight prompt budget uses a readable excerpt',()=>{
  const material=personaMaterial({sheet:sample,off:[]});
  const pick=(query,budget)=>chooseCharacterMemories(material.sections,query,budget);
  const exact=pick('Tell me a memory from when you were four.',16000);
  assert.equal(exact.sections.length,1);
  assert.equal(exact.sections[0].text,sample.childhood[0].text);
  const small=pick('Tell me a memory from childhood.',2000);
  assert.ok(small.sections.length && small.text.length<=2000);
  assert.ok(small.sections.every(s=>/[.!?][”’"']?$/.test(s.text)));
  assert.ok(material.voice.includes(sample.personality[0].voice));
  assert.ok(!material.voice.includes(sample.personality[0].text));
});

test('portrait passages follow the subject and the enabled personality choices',()=>{
  const entry={sheet:sample,off:['personality:1']};
  const {portraits}=personaMaterial(entry);
  assert.deepEqual(portraits.map(p=>p.label),[sample.personality[0].label]);
  const distinctive='Shelf brackets catch on the curtain. Put the curtain in place before choosing the bracket.';
  const portrait={label:'Observant',text:'Look at the room again. Walk to the other wall.\n\n'+distinctive};
  assert.deepEqual(characterPortraitPassages([portrait],'What brackets would suit the curtain?',false),[{label:'Observant',text:distinctive}]);
  assert.deepEqual(characterPortraitPassages([portrait],'A crossword competition',false),[]);
  assert.equal(characterPortraitPassages([portrait],'A crossword competition',true).length,1);
});

test('private full-memory requests read the entire enabled story offline, independently of the draft length',async t=>{
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected network request');});
  const entry={sheet:sample,off:[]};
  const open=title=>generateReply({},{title},{targetWords:30,contextChars:2000},undefined,null,'',undefined,entry,true);
  const fromFour=await open('Tell me a full memory from when you were four.');
  assert.equal(fromFour.reply,sample.childhood[0].text);
  assert.equal(fromFour.count,sample.childhood[0].text.split(/\s+/u).length);
  assert.equal(fromFour.reference.mode,'full-memory');
  assert.equal((await open('Show me a complete adult memory.')).reply,sample.adult[0].text);
  entry.off=['childhood:0'];
  await assert.rejects(open('Tell me a full memory from when you were four.'),/No enabled memory/);
  await assert.rejects(open('Tell me a full childhood memory about operating a zeppelin.'),/No enabled memory/);
  await assert.rejects(open('Tell me a full memory about a zeppelin from when you were five.'),/No enabled memory/);
  assert.equal(network.mock.callCount(),0);
  const short='I would keep the drawing alongside the map so you can look at both together.';
  network.mock.mockImplementation(async(_url,opts)=>Response.json({message:{content:isGroundingReview(JSON.parse(opts.body).messages)?'SUPPORTED':short}}));
  assert.equal((await open('Tell me a full memory, but summarize it in two sentences.')).reply,short);
  const publicReply=await generateReply({},{title:'Tell me a full memory from when you were five.'},{targetWords:30},undefined,null,'',undefined,entry,false);
  assert.equal(publicReply.reply,short);
  assert.equal(publicReply.reference.mode,'fictional-profile');
});

test('an unrelated everyday question gets the character voice with no biography',()=>{
  const material=personaMaterial({sheet:sample,off:[]});
  const unrelated=chooseCharacterMemories(material.sections,'Should I use TeX or Markdown for these equations?',16000);
  assert.equal(unrelated.sections.length,0);
  assert.equal(material.examples.length,2);
  const childhood=chooseCharacterMemories(material.sections,'What childhood memory stayed with you?',16000);
  assert.ok(childhood.sections.length>0 && childhood.sections.length<=2);
  assert.ok(childhood.sections.every(row=>row.heading.startsWith('Childhood')));
});

test('public drafts retry an invented routine without feeding that story back to the writer', async t=>{
  const texts=["I still keep all my trays in the old shed and write the names on my boots.",
    "You could pencil the names onto a tray map and keep it beside the pots."];
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const {messages}=JSON.parse(opts.body);
    if(isGroundingReview(messages)) return Response.json({message:{content:'SUPPORTED'}});
    requests.push(messages);
    return Response.json({message:{content:texts[requests.length-1]}});
  });
  const result=await generateReply({},{title:'How should I label seedlings?'},{targetWords:300},undefined,null,'',undefined,{sheet:sample,off:[]});
  assert.equal(result.reply,texts[1]);assert.equal(requests.length,2);
  assert.ok(!JSON.stringify(requests[1]).includes(texts[0]));
});

test('downloads and customization stay independent of the one active selection', () => {
  const lib=emptyLibrary(), other=sheets[0];
  installSheet(lib,sample); installSheet(lib,other);
  assert.equal(activeEntry(lib),null);
  setActive(lib,sample.id,true);
  setChoices(lib,sample.id,'childhood',[0],false);
  setChoices(lib,sample.id,'typos',[0,1],false);
  installSheet(lib,sample);
  assert.equal(enabledRows(activeEntry(lib),'childhood').length,11);
  assert.equal(personaMaterial(activeEntry(lib)).hasTypos,false);
  const markdown=exportSheet(activeEntry(lib));
  assert.ok(markdown.includes('fictional character') && markdown.includes(sample.childhood[1].text));
  assert.ok(!markdown.includes(sample.childhood[0].text) && !markdown.includes('## Typo habits'));
  setActive(lib,other.id,true);
  setActive(lib,sample.id,false);
  assert.equal(activeEntry(lib).sheet.name,other.name);
  assert.equal(enabledRows(activeEntry(lib),'childhood').length,12);
  setActive(lib,other.id,false);
  assert.equal(activeEntry(lib),null);
  setActive(lib,sample.id,true);
  assert.ok(!enabledRows(activeEntry(lib),'childhood').includes(sample.childhood[0]));
  assert.throws(()=>setChoices(lib,sample.id,'adult',[-1],false));
});

test('downloaded sheets must match the tagged catalog, its checksum, schema and limits', async t => {
  let respond;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.ok(url.startsWith(PROFILE_SOURCE));
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.redirect,'error');
    return respond(url.slice(PROFILE_SOURCE.length));
  });
  respond=async file=>new Response(await bytes(file));
  assert.deepEqual(await fetchCatalog(),listing.profiles);
  for (const item of listing.profiles) assert.equal((await downloadSheet(item)).id,item.id);
  const item=listing.profiles[0];
  await assert.rejects(downloadSheet({...item,name:'Wrong name'}),/differs/);
  await assert.rejects(downloadSheet({...item,id:'../anything'}),/Invalid/);
  respond=()=>new Response('{}');
  await assert.rejects(downloadSheet(item),/match/);
  respond=()=>new Response(JSON.stringify({...listing,profiles:[item,item]}));
  await assert.rejects(fetchCatalog(),/Invalid/);
  respond=()=>new Response('x'.repeat(256*1024+1));
  await assert.rejects(downloadSheet(item),/size/);
  respond=()=>new Response(null,{status:503});
  await assert.rejects(fetchCatalog(),/HTTP 503/);
  assert.throws(()=>validateSheet({...sample,fictional:false}),/Unsupported/);
  assert.throws(()=>validateSheet({...sample,adult:sample.adult.slice(1)}),/Incomplete/);
});

test('actual draft generation isolates selected character material, personal data and technical answers', async t => {
  const requests=[], lib=emptyLibrary();
  const output='The way the story turns on that small detail makes sense to me. Sometimes the first thing you remember about a place is an ordinary sound, and the rest of the room comes back after it.';
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(new URL(url).pathname,'/api/chat');
    const {messages}=JSON.parse(opts.body);
    if(isGroundingReview(messages)) return Response.json({message:{content:'SUPPORTED'}});
    requests.push(messages.map(message=>message.content).join('\n'));
    return new Response(JSON.stringify({message:{content:output}}));
  });
  installSheet(lib,sample); setActive(lib,sample.id,true);
  setChoices(lib,sample.id,'childhood',[0],false);
  setChoices(lib,sample.id,'typing',[0],false);
  const entry=activeEntry(lib);
  const store=new Proxy({}, {get(){throw Error('Read from the personal library');}});
  const settings={always:'PRIVATE_ALWAYS',contextChars:30000};
  const post={title:'What is a childhood memory that stayed with you?'};
  const write=(p,preview)=>generateReply(store,p,settings,undefined,{count:10,account:'PRIVATE_ACCOUNT'},'',undefined,entry,preview);
  assert.equal((await write(post,true)).reference.persona,sample.name);
  await write(post,false);
  await write({title:'Why does my Python script stop at import?'},false);
  assert.match(requests[0],/private character preview/);
  assert.ok(requests[0].includes(sample.childhood[1].text));
  assert.ok(requests[0].includes(sample.typing[1].example));
  assert.ok(!requests[0].includes(sample.childhood[0].text));
  for (const request of requests.slice(1)) {
    assert.ok(!request.includes(sample.childhood[1].text));
    assert.ok(!request.includes(sample.typing[1].example));
  }
  for(const request of requests) {
    assert.ok(request.includes(sample.typing[1].text));
    assert.ok(!request.includes(sample.typing[0].text));
    assert.ok(!request.includes(sample.typing[0].example));
    assert.doesNotMatch(request,/PRIVATE_/);
  }
  assert.ok(!requests[2].includes(sample.childhood[1].text) && !requests[2].includes(sample.role));
});
