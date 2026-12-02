import test from 'node:test';
import assert from 'node:assert/strict';
import {buildMessages,hasPersonalHistory,isTechnicalPost} from '../extension/core.mjs';
import {generateReply} from '../extension/engine.mjs';

test('technical topics are recognized with or without a subreddit or descriptive title', () => {
  for (const post of [
    {subreddit:'StableDiffusion',title:'Anyone have a better approach?'},
    {title:'PHP session keeps dropping after login'},
    {title:'What should I check?',body:'ComfyUI crashes when I load the second LoRA. I only have 8GB of VRAM.'},
    {title:'It stopped working',body:'I cannot tell why it fails.\n\x60\x60\x60python\nprint("hello")\n\x60\x60\x60'},
    {title:'Which SSD should I use for game storage?'},
    {title:'My laptop keeps freezing after restart'},
  ]) {
    assert.equal(isTechnicalPost(post),true,post.title);
  }
  assert.equal(isTechnicalPost({title:'Looking for support after a hospital visit',body:'I need help talking to my kids. https://example.test/guide'}),false);
  assert.equal(isTechnicalPost({title:'How do I care for a ball python?'}),false);
  assert.equal(isTechnicalPost({title:'How do we clear tonight’s raid?'}),false);
  assert.equal(isTechnicalPost({title:'What did you enjoy doing together as a family?'}),false);
});

test('technical prompts exclude private notes and free-form reference guidance', () => {
  const post={title:'Why is Docker restarting this container?',body:'The log ends before startup completes.'};
  const settings={targetWords:75,typo:'light',always:'PRIVATE_ALWAYS'};
  const messages=buildMessages(post,'PRIVATE_REFERENCE',settings);
  assert.match(messages[0].content,/practical technical advice/i);
  assert.match(messages[0].content,/between 10 and 75 words/);
  assert.match(messages[0].content,/occasional natural-looking typo/);
  assert.match(messages[1].content,/Docker restarting/);
  assert.doesNotMatch(JSON.stringify(messages),/PRIVATE_/);
});

test('personal claims are distinguished from conversational recommendations', () => {
  for (const phrase of ['I went to the ER.', 'I’ve worked in the ER.', 'I play trumpet.', 'My kids had the same problem.']) {
    assert.equal(hasPersonalHistory(phrase),true,phrase);
  }
  assert.equal(hasPersonalHistory('I’d check which interpreter starts the script.'),false);
});

test('technical drafts bypass the reference and regenerate if the model adds a personal claim', async t => {
  const requests=[];
  const invented='My kids have seen this happen too. Try using the project virtual environment and make sure the package manager and the interpreter point to the same installation before running the script again.';
  const advice='I’d start by running python -m pip show requests from the same terminal that runs the script. If the package is missing there, activate the project virtual environment and install it from that interpreter.';
  const mock=t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(new URL(url).pathname,'/api/chat');
    const payload=JSON.parse(options.body);
    requests.push(payload.messages);
    return new Response(JSON.stringify({message:{content:requests.length===1?invented:advice}}),{status:200});
  });
  const store=new Proxy({}, {get(){throw new Error('The technical path must not read the saved reference or Q&A');}});
  const result=await generateReply(store,{title:'My Python script cannot import requests'},{
    always:'PRIVATE_ALWAYS',targetWords:60,creativity:0.4,
  });
  assert.equal(mock.mock.callCount(),2);
  assert.equal(result.reply,advice);
  assert.equal(result.reference.mode,'technical-advice');
  assert.deepEqual(result.reference.sections,[]);
  assert.doesNotMatch(JSON.stringify(requests),/PRIVATE_ALWAYS|My kids/);
});
