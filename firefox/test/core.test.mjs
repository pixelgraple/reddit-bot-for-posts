import test from 'node:test';
import assert from 'node:assert/strict';
import {chunkReference,chooseReference,cosine,buildMessages,normalizeSettings,redditPostUrl,validateReply} from '../extension/core.mjs';
import {previousComments,fetchPostData,verifiedRedditUsername,RedditAccountError,send} from '../extension/browser.mjs';

test('a 20,000-line reference is chunked without losing its beginning, middle or end',()=>{
  const lines=Array.from({length:20000},(_,i)=>`Line ${i}: personal reference marker${i} describes my view.`);
  const text='# My views\n'+lines.join('\n'),chunks=chunkReference(text);
  assert.ok(chunks.length>500);
  for(const i of [0,542,10000,19999])assert.ok(chunks.some(c=>c.text.includes(`marker${i}`)));
  assert.ok(chunks.every(c=>c.text.length<=1800));
});

test('semantic and lexical retrieval finds the matching view in a long reference',()=>{
  const chunks=chunkReference('# Food\n'+('I like apples and oatmeal.\n'.repeat(140))+'\n# Family\nMy father believed kindness matters most when someone is struggling.\n'+'Other stories.\n'.repeat(150));
  for(const chunk of chunks)chunk.vector=chunk.heading==='Family'&&chunk.text.includes('kindness')?[1,0]:[0,1];
  const chosen=chooseReference(chunks,'How does your dad treat someone who is having a hard time?',[1,0],2000);
  assert.equal(chosen.mode,'selected');assert.match(chosen.text,/father believed kindness/);
  assert.ok(chosen.text.length<=2000);
  assert.equal(cosine([1,0],[1,0]),1);
});

test('a short reference is included completely and instructions prohibit invented experiences',()=>{
  const chunks=chunkReference('# Family\nMy father likes gardening.\n# Food\nI like peaches.');
  const chosen=chooseReference(chunks,'What is your favorite food?',[1,0],2000);
  assert.equal(chosen.mode,'complete');assert.match(chosen.text,/gardening/);assert.match(chosen.text,/peaches/);
  const messages=buildMessages({title:'A question',body:'Can you share?'},chosen.text,{targetWords:90,typo:'light'});
  assert.match(messages[0].content,/Never invent a personal experience/);
  assert.match(messages[0].content,/between 10 and 90 words/);
  assert.equal(validateReply('Pencil still reads just fine after the paper gets wet.').valid,true);
  assert.match(messages[0].content,/occasional natural-looking typo/);
});

test('a long reference keeps explicit voice examples alongside the matching topic',()=>{
  const chunks=[{id:0,heading:'Example replies',text:'A little dry humor goes a long way.',vector:[0,1]},
    {id:1,heading:'Trays',text:'My trays need pencil labels.',vector:[1,0]},
    ...Array.from({length:8},(_,i)=>({id:i+2,heading:'Storage',text:'The tall shelves hold the boxes. '.repeat(15),vector:[0,1]}))];
  const chosen=chooseReference(chunks,'What labels go on the trays?',[1,0],2000);
  assert.ok(chosen.text.length<=2000);
  assert.match(chosen.text,/dry humor/);
  assert.match(chosen.text,/pencil labels/);
});

test('reply validation, length controls, and Reddit URLs enforce boundaries',()=>{
  assert.deepEqual(normalizeSettings({targetWords:1}).replyLength,{min:10,max:30});
  assert.deepEqual(normalizeSettings({targetWords:900}).replyLength,{min:10,max:300});
  assert.equal(validateReply('hello').valid,false);
  assert.equal(validateReply('word '.repeat(30)).valid,true);
  assert.equal(validateReply('word '.repeat(301)).valid,false);
  assert.equal(redditPostUrl('https://www.reddit.com/r/test/comments/abc123/title/','test').id,'abc123');
  assert.equal(redditPostUrl('https://www.reddit.com/r/test/comments/abc123/title/?tracking=1','test').url,'https://www.reddit.com/r/test/comments/abc123/title/');
  assert.equal(redditPostUrl('https://evil.example/r/test/comments/abc123/','test'),null);
  assert.equal(redditPostUrl('https://www.reddit.com/r/other/comments/abc123/','test'),null);
});

test('post data validates identity and respects real locked and archived flags',async()=>{
  const original=globalThis.fetch;
  try{
    const item={id:'abc123',subreddit:'test',title:'Question',selftext:'The full post',locked:false,archived:false,permalink:'/r/test/comments/abc123/title/',created_utc:123};
    globalThis.fetch=async()=>({ok:true,json:async()=>[{data:{children:[{kind:'t3',data:item}]}}]});
    const post=await fetchPostData('https://www.reddit.com/r/test/comments/abc123/title/');
    assert.equal(post.body,'The full post');assert.equal(post.locked,false);assert.equal(post.createdUtc,123);
    item.locked=true;assert.equal((await fetchPostData(post.url)).locked,true);
    item.locked=false;item.archived=true;assert.equal((await fetchPostData(post.url)).locked,true);
    item.id='different';await assert.rejects(()=>fetchPostData(post.url),/incomplete post information/);
    globalThis.fetch=async()=>({ok:false,status:429});await assert.rejects(()=>fetchPostData(post.url),/rate-limiting/);
  }finally{globalThis.fetch=original;}
});

test('history is checked to the oldest post and cannot silently pass when Reddit rejects it',async()=>{
  const original=globalThis.fetch;
  try {
    globalThis.fetch=async()=>({ok:true,json:async()=>({data:{after:'next',children:[{data:{link_id:'t3_abc',created_utc:1000}},{data:{link_id:'t3_xyz',created_utc:300}}]}})});
    const result=await previousComments('example_user',500);assert.deepEqual([...result],['abc','xyz']);
    globalThis.fetch=async()=>({ok:false,status:403});
    await assert.rejects(()=>previousComments('example_user',500),/The batch was stopped/);
    await assert.rejects(()=>previousComments('invalid user!',500),/username/);
  } finally {globalThis.fetch=original;}
});

test('a lost response never causes a second submission', async t => {
  const original = globalThis.browser;
  t.after(() => { if (original === undefined) delete globalThis.browser; else globalThis.browser = original; });
  let sends = 0, injections = 0;
  globalThis.browser = {
    tabs: {sendMessage: async () => { sends++; throw new Error('The message port closed before a response was received.'); }},
    scripting: {executeScript: async () => { injections++; }},
  };
  await assert.rejects(send(1, 'voice:submit'), /port closed/);
  assert.equal(sends, 1);
  assert.equal(injections, 0);
  globalThis.browser.tabs.sendMessage = async () => {
    if (!injections) throw new Error('Could not establish connection. Receiving end does not exist.');
    return {ok: true, value: true};
  };
  assert.equal(await send(1, 'voice:prepare'), true);
  assert.equal(injections, 1);
});

test('account checks read Reddit account envelopes, detect guests and report real account changes', async t => {
  t.mock.method(globalThis, 'fetch');
  const originalChrome = globalThis.browser;
  const tabs = [];
  const checkedTabs = [];
  globalThis.browser = {
    tabs: {query: async () => tabs},
    scripting: {executeScript: async ({target, func}) => {
      checkedTabs.push(target.tabId);
      return [{result: await func()}];
    }},
  };
  t.after(() => {
    if (originalChrome === undefined) delete globalThis.browser;
    else globalThis.browser = originalChrome;
  });
  function respond(body, status = 200) {
    globalThis.fetch.mock.mockImplementation(async (url, options) => {
      assert.equal(url.pathname, '/api/me.json');
      assert.equal(options.credentials, 'include');
      assert.equal(options.cache, 'no-store');
      return new Response(JSON.stringify(body), {status});
    });
  }
  respond({kind: 't2', data: {name: 'Example-User'}});
  assert.equal(await verifiedRedditUsername(' /u/eXample-uSer '), 'Example-User');
  tabs.push({id: 8}, {id: 12, active: true});
  assert.equal(await verifiedRedditUsername(), 'Example-User');
  assert.deepEqual(checkedTabs, [12]);
  respond({name: 'Other_User'});
  await assert.rejects(verifiedRedditUsername('Example-User', 8), /u\/Other_User.*u\/Example-User/);
  assert.equal(checkedTabs.at(-1), 8);
  for (const guest of [{data: {features: {}}}, {data: null}, {}]) {
    respond(guest);
    await assert.rejects(verifiedRedditUsername('Example-User'), /signed out/);
  }
  for (const invalid of [{kind: 't3', data: {name: 't3_abc'}}, {kind: 't2', data: {}}, {data: 'invalid'}, {error: 403}]) {
    respond(invalid);
    await assert.rejects(verifiedRedditUsername(), /unreadable/);
  }
  respond({}, 403);
  await assert.rejects(verifiedRedditUsername(), /HTTP 403/);
  respond({}, 429);
  await assert.rejects(verifiedRedditUsername(), /limited account checks/);
  globalThis.fetch.mock.mockImplementation(async () => { throw new Error('offline'); });
  await assert.rejects(verifiedRedditUsername(), RedditAccountError);
});
