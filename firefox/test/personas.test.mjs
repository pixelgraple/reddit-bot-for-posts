import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {catalog} from '../../profiles/build-index.mjs';
import {activeEntry, downloadSheet, emptyLibrary, enabledRows, exportSheet, fetchCatalog, installSheet,
  personaMaterial, PROFILE_SOURCE, refreshInstalledExamples, setActive, setChoices, validateSheet} from '../extension/personas.mjs';
import {chooseCharacterMemories} from '../extension/core.mjs';
import {generateReply} from '../extension/engine.mjs';

const folder = new URL('../../profiles/', import.meta.url);
const bytes = file => readFile(new URL(file,folder));
const listing = JSON.parse(await bytes('catalog.json'));
const sheets = await Promise.all(listing.profiles.map(async p => validateSheet(JSON.parse(await bytes(p.id+'.json')))));
const sample = sheets.find(p=>p.id==='mara-bell');

test('the release catalog matches all 30 sheets, their hashes and 720 unique memories', async () => {
  assert.deepEqual(await catalog(), listing);
  assert.equal(sheets.length,30);
  assert.equal(new Set(sheets.map(p=>p.name)).size,30);
  const roles = new Set(sheets.map(p=>p.role.toLowerCase()));
  for (const role of ['farmer','family doctor','school office worker','cps worker','lawyer','gamer boy','gamer girl','e-girl','pastor','diesel truck driver','mechanic','carpenter','dentist']) assert.ok(roles.has(role),role);
  const all = new Set();
  for (const p of sheets) {
    assert.ok(p.typing.every(row=>typeof row.example==='string' && row.example.length>=12 && row.example.length<=240));
    assert.deepEqual([...new Set(p.childhood.map(m=>m.age))].sort((a,b)=>a-b),[4,5,6,7,8,9,10,11,12],p.name);
    for (const m of [...p.childhood,...p.adult]) {
      const normalized = m.text.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
      assert.ok(!all.has(normalized),p.name+' contains a repeated memory');
      all.add(normalized);
    }
  }
  assert.equal(all.size,720);
});

test('existing offline-ready sheets gain examples without changing facets, selection or a concurrent removal', async t=>{
  const library=emptyLibrary(), other=sheets.find(p=>p.id==='harlan-moss');
  const old=sheet=>{const copy=structuredClone(sheet);for(const row of copy.typing)delete row.example;return copy;};
  const store={get:async()=>library,updateLibrary:async fn=>fn(library)};
  const network=t.mock.method(globalThis,'fetch',async()=>Response.json(listing));
  await refreshInstalledExamples(store);
  assert.equal(network.mock.callCount(),0);
  installSheet(library,old(sample));installSheet(library,old(other));setActive(library,sample.id,true);
  setChoices(library,sample.id,'typing',[0],false);
  const off=library.items[sample.id].off.slice();
  store.updateLibrary=async fn=>{delete library.items[other.id];return fn(library);};
  assert.equal(await refreshInstalledExamples(store),true);
  assert.equal(library.active,sample.id);assert.deepEqual(library.items[sample.id].off,off);
  assert.equal(library.items[other.id],undefined);
  assert.deepEqual(personaMaterial(library.items[sample.id]).examples,[sample.typing[1].example]);
  await refreshInstalledExamples(store);
  assert.equal(network.mock.callCount(),1);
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
    requests.push(JSON.parse(opts.body).messages);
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
  respond=()=>new Response('x'.repeat(64001));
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
    requests.push(JSON.parse(opts.body).messages.map(message=>message.content).join('\n'));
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
  assert.match(requests[1],/fictional example/);
  for (const request of requests.slice(0,2)) {
    assert.ok(request.includes(sample.childhood[1].text));
    assert.ok(!request.includes(sample.childhood[0].text));
  }
  for(const request of requests) {
    assert.ok(request.includes(sample.typing[1].text));
    assert.ok(!request.includes(sample.typing[0].text));
    assert.ok(request.includes(sample.typing[1].example));
    assert.ok(!request.includes(sample.typing[0].example));
    assert.doesNotMatch(request,/PRIVATE_/);
  }
  assert.ok(!requests[2].includes(sample.childhood[1].text) && !requests[2].includes(sample.role));
});
