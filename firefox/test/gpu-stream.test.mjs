import test from 'node:test';
import assert from 'node:assert/strict';
import {infer} from '../extension/gpu-client.mjs';
import {liveDraft} from '../extension/live-draft.mjs';

test('native GPU words reach the studio before completion and a revision replaces the preview', async t => {
  const old = globalThis.browser;
  t.after(() => { if (old === undefined) delete globalThis.browser; else globalThis.browser = old; });
  let receive;
  const port = {onMessage: {addListener: fn => { receive = fn; }}, onDisconnect: {addListener() {}},
    postMessage() {}, disconnect() {}};
  globalThis.browser = {runtime: {connectNative: () => port}};
  const output = {value: '', scrollTop: 0, clientHeight: 100, scrollHeight: 100};
  const count = {}, status = {}, report = liveDraft(output, count, status);
  const draft = infer({action: 'chat'}, text => report({stage: 'text', text}));
  receive({text: 'First '});
  assert.equal(output.value, 'First ');
  assert.equal(status.textContent, 'Writing…');
  receive({text: 'words.'});
  assert.equal(count.textContent, '2 words');
  receive({done: true});
  assert.equal(await draft, 'First words.');
  report({stage: 'revising'});
  assert.equal(output.value, '');
  report({stage: 'text', text: 'Replacement'});
  assert.equal(output.value, 'Replacement');
});

test('a disconnected native stream rejects the partial draft', async t => {
  const old = globalThis.browser;
  t.after(() => { if (old === undefined) delete globalThis.browser; else globalThis.browser = old; });
  let receive, lost;
  const port = {onMessage: {addListener: fn => { receive = fn; }}, onDisconnect: {addListener: fn => { lost = fn; }},
    postMessage() {}, disconnect() { throw Error('already disconnected'); }};
  globalThis.browser = {runtime: {connectNative: () => port}};
  const draft = infer({action: 'chat'});
  receive({text: 'Partial'});
  lost();
  await assert.rejects(draft, /connection closed/);
});
