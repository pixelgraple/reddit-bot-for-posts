import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {choiceKey, emptyLibrary, enabledRows, exportSheet, installSheet, MAX_SHEET_BYTES, memoryNumbers, personaMaterial,
  PROFILE_SOURCE, refreshInstalledSheets, setActive, setChoices, validateSheet} from '../extension/personas.mjs';
import {requestedFullMemory} from '../extension/core.mjs';
import {generateReply} from '../extension/engine.mjs';
import {expandedSheet,legacySheet} from './fixtures/profile-memory-sheets.mjs';

const read = async id=>JSON.parse(await readFile(new URL('../../profiles/'+id+'.json',import.meta.url),'utf8'));
const [mara,harlan]=await Promise.all(['mara-bell','harlan-moss'].map(read));
const editions=[expandedSheet(mara),expandedSheet(harlan)];
const rowsAt=(sheet,group,age)=>sheet[group].filter(row=>row.age===age);

test('numbered memories retain their displayed identity after reordering or disabling choices',()=>{
  const sheet=expandedSheet(harlan);
  const target=sheet.childhood.find(row=>row.id==='age-4-6');
  assert.ok(target);
  assert.equal(memoryNumbers(sheet,'childhood').get(target),6);
  sheet.childhood=[...sheet.childhood.slice(0,12),...sheet.childhood.slice(12).reverse()];
  validateSheet(sheet);
  assert.equal(memoryNumbers(sheet,'childhood').get(target),6);
  const entry={sheet,off:[]};
  const get=query=>requestedFullMemory(personaMaterial(entry).sections,query);
  for (const query of ['Read the full childhood memory 6 at age 4',
    'Show the full childhood memory #6 at age 4','Read the full childhood memory six at age 4',
    'Read the full memory at age 4, memory 6.','Read the full childhood memory at age 4, number 6.']) {
    assert.equal(get(query).memoryId,target.id);
    assert.equal(get(query).text,target.text);
  }
  const adultAge=sheet.adult[0].age;
  const adultTarget=sheet.adult.find(row=>row.age===adultAge && memoryNumbers(sheet,'adult').get(row)===4);
  assert.equal(get(`Read the full adult memory 4 at age ${adultAge}`).memoryId,adultTarget.id);
  const exported=exportSheet(entry);
  assert.ok(exported.indexOf('### Age 4 · Memory 1')<exported.indexOf('### Age 4 · Memory 6'));
  entry.off.push(choiceKey(sheet,'childhood',sheet.childhood.indexOf(target)));
  assert.throws(()=>get('Read the full childhood memory 6 at age 4'),/No enabled memory/);
  assert.throws(()=>get('Read the full childhood memory 6'),/Include an age/);
  assert.throws(()=>get('Read the full childhood memory 7 at age 4'),/No enabled memory/);
  assert.throws(()=>get('Read the full childhood memory 5 at age 4, memory 6'),/one numbered memory/);
  assert.equal(get('Read the full childhood memory 5 at age 4').memoryNumber,5);
  assert.equal(get('Tell me a full memory from when you were eighteen.').age,18);
  assert.equal(get('Tell me a full memory from when you were fifty-two.').age,52);
  const centenarian={id:0,period:'adult',age:100,memoryNumber:3,summary:'A hundredth year.',text:'A hundredth year.'};
  assert.equal(requestedFullMemory([centenarian],'Read the full adult memory three at age one hundred.'),centenarian);
  const maraEntry={sheet:expandedSheet(mara),off:[]};
  const receipt=requestedFullMemory(personaMaterial(maraEntry).sections,'Read the full memory about printed receipt number four at age 37.');
  assert.equal(receipt.memoryId,'original-08');
  assert.match(receipt.text,/printed receipt number four/);
  const bus=sheet.adult.find(row=>row.id==='age-50-6');
  bus.summary='A conversation about the number nine bus.';
  bus.text='We discussed the number nine bus at the lunch table.';
  assert.equal(get('Read the full memory about the number nine bus at age 50.').memoryId,bus.id);
});

test('a preview containing Reddit source context uses grounded drafting, not direct memory reading',async t=>{
  const sheet=expandedSheet(harlan), entry={sheet,off:[],replyLength:{min:5,max:18}};
  const reply='That sounds like a story you could explore more.';
  const network=t.mock.method(globalThis,'fetch',async (_url,opts)=>{
    const messages=JSON.parse(opts.body).messages;
    return Response.json({message:{content:messages[0].content.startsWith('Check the factual grounding')?'SUPPORTED':reply}});
  });
  const title='Tell me a full childhood memory 6 at age 4.';
  const read=await generateReply({},{title},{},undefined,null,'',undefined,entry,true);
  assert.equal(read.reference.mode,'full-memory');
  assert.equal(read.reference.sections[0].memoryNumber,6);
  for (const privateTitle of ['Read the full story from when you were four.','Read the full story at age 4.']) {
    const full=await generateReply({},{title:privateTitle},{},undefined,null,'',undefined,entry,true);
    assert.equal(full.reference.mode,'full-memory');
    assert.equal(full.reference.sections[0].age,4);
  }
  assert.equal(network.mock.callCount(),0);
  for (const context of [{subreddit:'AskReddit'}, {permalink:'https://reddit.com/r/test/comments/abc'},
    {media:'video'}, {comments:['A discussion comment.']}]) {
    const result=await generateReply({},{title,...context},{},undefined,null,'',undefined,entry,true);
    assert.equal(result.reply,reply);
    assert.notEqual(result.reference.mode,'full-memory');
    assert.ok(result.count<=18);
  }
  assert.ok(network.mock.callCount()>0);
});

function responses() {
  const files=new Map();
  const profiles=editions.map(sheet=>{
    const body=JSON.stringify(sheet);
    files.set(sheet.id+'.json',body);
    const {id,name,role,group,age,summary}=sheet;
    return {id,name,role,group,age,summary,sha256:createHash('sha256').update(body).digest('hex')};
  });
  files.set('catalog.json',JSON.stringify({schema:3,profiles}));
  return url=>{
    assert.ok(url.startsWith(PROFILE_SOURCE));
    const value=files.get(url.slice(PROFILE_SOURCE.length));
    return new Response(value??null,{status:value?200:404});
  };
}

test('the extended edition keeps every original row and accepts six memories at each distinct original age',()=>{
  assert.match(PROFILE_SOURCE,/\/v2\.10\.0\/profiles\/$/);
  assert.ok(MAX_SHEET_BYTES>=512*1024);
  for (const source of [mara,harlan]) {
    assert.doesNotThrow(()=>validateSheet(legacySheet(source,1)));
    assert.doesNotThrow(()=>validateSheet(legacySheet(source,2)));
    const edition=validateSheet(expandedSheet(source));
    for (const group of ['childhood','adult']) {
      const original=legacySheet(source)[group];
      const ages=new Set(original.map(row=>row.age));
      assert.equal(edition[group].length,6*ages.size);
      assert.ok(group!=='childhood' || ages.size<12,'childhood contains repeated original years');
      for (const [index,row] of original.entries()) {
        assert.equal(edition[group][index].text,row.text);
        assert.equal(edition[group][index].summary,row.summary);
        assert.equal(edition[group][index].age,row.age);
      }
      for (const age of ages) assert.equal(rowsAt(edition,group,age).length,6);
    }
  }
});

test('duplicate stories, reused IDs, lost originals, unbalanced years and unlisted ages fail validation',()=>{
  const rejects=(change,reason)=>{
    const edition=structuredClone(editions[0]);
    change(edition);
    assert.throws(()=>validateSheet(edition),reason);
  };
  rejects(p=>{p.childhood[15].text=p.childhood[24].text;},/duplicate profile entry/);
  rejects(p=>{p.childhood[15].id=p.childhood[24].id;},/duplicate memory ID/);
  rejects(p=>{[p.childhood[0],p.childhood[1]]=[p.childhood[1],p.childhood[0]];},/original memories/);
  rejects(p=>{p.childhood[12].id='original-16';},/original ID/);
  rejects(p=>{p.childhood.pop();},/six distinct/);
  rejects(p=>{p.childhood.push({...p.childhood[12],id:'extra-copy',text:'An additional distinct sample.'});},/six distinct/);
  rejects(p=>{
    const previous=new Set(p.adult.slice(0,12).map(r=>r.age));
    p.adult[12].age=Array.from({length:p.age-17},(_,i)=>18+i).find(age=>!previous.has(age));
  },/Unexpected memory age/);
});

test('two original memories at one age stay independent alongside four additions, including after appended rows reorder',()=>{
  const sheet=structuredClone(editions[0]), library=emptyLibrary();
  installSheet(library,sheet);
  const repeated=sheet.childhood.slice(0,12).find(row=>sheet.childhood.slice(0,12).filter(other=>other.age===row.age).length===2);
  const [one,two,three,four]=rowsAt(sheet,'childhood',repeated.age);
  const entry=library.items[sheet.id];
  setChoices(library,sheet.id,'childhood',[one.id,three.id],false);
  assert.ok(entry.off.includes('childhood:'+one.id));
  assert.ok(entry.off.includes(choiceKey(sheet,'childhood',sheet.childhood.indexOf(three))));
  assert.throws(()=>setChoices(library,sheet.id,'childhood',['unknown'],true),/Unknown profile choice/);
  sheet.childhood=[...sheet.childhood.slice(0,12),...sheet.childhood.slice(12).reverse()];
  validateSheet(sheet);
  const remaining=enabledRows(entry,'childhood').filter(row=>row.age===repeated.age);
  assert.equal(remaining.length,4);
  assert.ok(remaining.includes(two) && remaining.includes(four));
  const material=personaMaterial(entry).sections.filter(row=>row.period==='childhood');
  assert.ok(material.some(row=>row.memoryId===two.id));
  assert.ok(!material.some(row=>row.memoryId===one.id || row.memoryId===three.id));
  const markdown=exportSheet(entry);
  assert.ok(markdown.includes(two.text) && markdown.includes(four.text));
  assert.ok(markdown.includes('### Age '+repeated.age+' · Memory 2'));
  assert.ok(!markdown.includes(one.text) && !markdown.includes(three.text));
});

test('a download in flight respects the latest active file, original and whole-phase toggles, custom reply range and removed profile',async t=>{
  const library=emptyLibrary();
  installSheet(library,legacySheet(mara,1));
  installSheet(library,legacySheet(harlan,2));
  setActive(library,mara.id,true);
  let beforeCommit;
  const started=new Promise(resolve=>{beforeCommit=resolve;});
  let finish;
  const proceed=new Promise(resolve=>{finish=resolve;});
  const reply=responses();
  const network=t.mock.method(globalThis,'fetch',async url=>{
    if (url.endsWith(mara.id+'.json')) {beforeCommit();await proceed;}
    return reply(url);
  });
  const store={getLibraryView:async selected=>{assert.equal(selected,null);return library;},
    updateLibrary:async(fn,ids)=>{assert.equal(ids.length,1);return fn(library);}};
  const upgrading=refreshInstalledSheets(store);
  await started;
  library.file={hash:'independent-file'};
  library.active='@file';
  const entry=library.items[mara.id];
  entry.replyLength={min:75,max:125};
  setChoices(library,mara.id,'typing',[1],false);
  setChoices(library,mara.id,'adult',entry.sheet.adult.keys(),false);
  setChoices(library,mara.id,'childhood',[4,6],false);
  delete library.items[harlan.id];
  finish();
  assert.equal(await upgrading,true);
  assert.deepEqual(library.file,{hash:'independent-file'});
  assert.equal(library.active,'@file');
  assert.deepEqual(entry.replyLength,{min:75,max:125});
  assert.deepEqual(enabledRows(entry,'adult'),[]);
  assert.deepEqual(enabledRows(entry,'childhood'),entry.sheet.childhood.filter((_,i)=>i!==4 && i!==6));
  assert.ok(entry.off.includes('typing:1') && entry.off.includes('typos:1'));
  assert.ok(!entry.off.some(key=>/^(?:adult|childhood):\d+$/.test(key)));
  assert.equal(library.items[harlan.id],undefined);
  const requests=network.mock.callCount();
  assert.equal(await refreshInstalledSheets(store),false);
  assert.equal(network.mock.callCount(),requests);
});

test('an interrupted profile update leaves it readable and retries only the missing upgrade', async t=>{
  const library=emptyLibrary(), reply=responses(), downloaded=[];
  for (const source of [mara,harlan]) installSheet(library,legacySheet(source));
  const old=library.items[mara.id].sheet;
  setActive(library,mara.id,true);
  let interrupted=true;
  const store={getLibraryView:async()=>library,updateLibrary:async fn=>fn(library)};
  t.mock.method(globalThis,'fetch',async url=>{
    downloaded.push(url.slice(PROFILE_SOURCE.length));
    return url.endsWith(mara.id+'.json') && interrupted ? new Response(null,{status:503}) : reply(url);
  });
  await assert.rejects(refreshInstalledSheets(store),/503/);
  assert.equal(library.items[mara.id].sheet,old);
  assert.equal(library.items[harlan.id].sheet.schema,3);
  assert.equal(library.active,mara.id);
  downloaded.length=0;
  interrupted=false;
  assert.equal(await refreshInstalledSheets(store),true);
  assert.deepEqual(downloaded,['catalog.json',mara.id+'.json']);
  assert.equal(library.items[mara.id].sheet.schema,3);
  assert.equal(library.active,mara.id);
});
