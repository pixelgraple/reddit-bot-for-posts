import test from 'node:test';
import assert from 'node:assert/strict';
import {cancelReply, deliverDueReply, enqueueReply, recoverInterrupted, setQueuePaused} from '../extension/posting.mjs';

function fixture() {
  const queue = {ids:[], nextAt:0, activeId:null, paused:''};
  const drafts = Object.fromEntries(['abc', 'def', 'ghi'].map(postId => {
    const id = 'test:' + postId;
    return [id, {id, postId, subreddit:'test', reply:'An edited reply', status:'draft',
      url:`https://www.reddit.com/r/test/comments/${postId}/`}];
  }));
  const store = {async updatePostingQueue(id, update) { return update(queue, drafts[id || queue.ids[0]]); }};
  const approve = id => enqueueReply(store, {id, account:'example_user', reply:drafts[id].reply});
  return {store, queue, drafts, approve};
}

test('only the FIFO head gets a timer, even with repeated approvals, cancellation and an early wake', async t => {
  const {store, queue, approve} = fixture();
  const now = 1000000;
  t.mock.method(Date, 'now', () => now);
  const random = t.mock.method(Math, 'random', () => 0);
  await approve('test:abc');
  assert.equal(queue.nextAt, now + 15 * 60000);
  await approve('test:abc');
  await approve('test:def');
  await approve('test:ghi');
  assert.equal(random.mock.callCount(), 1);
  await deliverDueReply(store, () => assert.fail('An early wake opened a post'));
  await cancelReply(store, 'test:def');
  assert.deepEqual(queue.ids, ['test:abc', 'test:ghi']);
  assert.equal(queue.nextAt, now + 15 * 60000);
  random.mock.mockImplementation(() => 0.999999);
  await setQueuePaused(store, true);
  assert.equal(queue.nextAt, 0);
  await setQueuePaused(store, false);
  assert.equal(queue.nextAt, now + 35 * 60000);
  await cancelReply(store, 'test:abc');
  await cancelReply(store, 'test:ghi');
  assert.equal(queue.nextAt, 0);
});

test('a worker restart preserves waiting times and never retries a possible click', async () => {
  for (const [interrupted, recovered] of [['preparing','draft'], ['submitting','uncertain']]) {
    const {store, queue, drafts, approve} = fixture();
    await approve('test:abc');
    await approve('test:def');
    const due = queue.nextAt;
    await recoverInterrupted(store);
    assert.equal(queue.nextAt, due);
    queue.activeId = 'test:abc';
    queue.nextAt = 0;
    drafts['test:abc'].status = interrupted;
    await recoverInterrupted(store);
    assert.deepEqual(queue.ids, ['test:def']);
    assert.equal(drafts['test:abc'].status, recovered);
    assert.equal(drafts['test:def'].status, 'queued');
    assert.ok(queue.paused);
    assert.equal(queue.nextAt, 0);
    await deliverDueReply(store, () => assert.fail('A paused queue opened a post'));
    if (interrupted === 'submitting') await assert.rejects(approve('test:abc'));
  }
});
