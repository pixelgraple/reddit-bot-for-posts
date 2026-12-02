import {openPost, previousComments, readPost, send, verifiedRedditUsername} from './browser.mjs';
import {redditPostUrl} from './core.mjs';
import {blocksAiComments,readCommunityRules} from './community.mjs';

const minDelaySeconds = 15 * 60;
const maxDelaySeconds = 35 * 60;

function startNextTimer(queue) {
  queue.nextAt = 0;
  if (!queue.ids.length || queue.activeId || queue.paused) return;
  const seconds = minDelaySeconds + Math.floor(Math.random() * (maxDelaySeconds - minDelaySeconds + 1));
  queue.nextAt = Date.now() + seconds * 1000;
}

export async function enqueueReply(store, {id, reply, account}) {
  if (!id || !reply?.trim() || !/^[A-Za-z0-9_-]{1,20}$/.test(account || '')) {
    throw new Error('Review the reply and verify the Reddit account before scheduling it.');
  }
  return store.updatePostingQueue(id, (queue, draft) => {
    if (draft?.status === 'queued' && queue.ids.includes(id) &&
        draft.reply === reply && draft.postingAccount === account) return false;
    if (!draft || !['draft', 'approved'].includes(draft.status) || draft.reply !== reply || queue.ids.includes(id)) {
      throw new Error('This draft changed. Refresh the review queue before approving it.');
    }
    if (redditPostUrl(draft.url, draft.subreddit)?.id !== draft.postId || !draft.postId) {
      throw new Error('The link for this draft does not match the original Reddit post.');
    }
    draft.status = 'queued';
    draft.postingAccount = account;
    delete draft.postingError;
    draft.updated = Date.now();
    queue.ids.push(id);
    if (queue.ids.length === 1) startNextTimer(queue);
  });
}

export function cancelReply(store, id) {
  return store.updatePostingQueue(id, (queue, draft) => {
    const position = queue.ids.indexOf(id);
    if (position < 0 || draft?.status !== 'queued' || queue.activeId === id) {
      throw new Error('This reply is no longer waiting. Refresh the posting queue.');
    }
    queue.ids.splice(position, 1);
    draft.status = 'draft';
    draft.updated = Date.now();
    delete draft.postingAccount;
    if (position === 0) startNextTimer(queue);
  });
}

export function setQueuePaused(store, paused) {
  return store.updatePostingQueue(null, queue => {
    if (paused === Boolean(queue.paused) || (paused && !queue.ids.length)) return false;
    queue.paused = paused ? 'Paused by you.' : '';
    startNextTimer(queue);
  });
}

function finishHead(queue, draft, status, error = '') {
  queue.ids.shift();
  queue.activeId = null;
  if (draft) {
    draft.status = status;
    draft.updated = Date.now();
    if (error) draft.postingError = error;
    else delete draft.postingError;
  }
  if (error) queue.paused = error;
  startNextTimer(queue);
}

// Only a newly started worker runs recovery. The submitting marker is committed
// before sending the click, so an interrupted submission can never be replayed.
export function recoverInterrupted(store) {
  return store.updatePostingQueue(null, (queue, draft) => {
    if (!queue.activeId) return false;
    const uncertain = draft?.status === 'submitting';
    const error = uncertain ? 'Posting was interrupted. Check Reddit for this reply before continuing.' :
      'Posting was interrupted before submission. Review the draft before scheduling it again.';
    finishHead(queue, draft, uncertain ? 'uncertain' : 'draft', error);
  });
}

export async function deliverDueReply(store, onStart) {
  const draft = await store.updatePostingQueue(null, (queue, head) => {
    if (queue.activeId || queue.paused || !queue.nextAt || queue.nextAt > Date.now()) return false;
    if (head?.status !== 'queued' || !head.postingAccount) {
      // Do not resurrect an already posted or uncertain draft on a stale entry.
      finishHead(queue, null, null, 'The next draft changed. Check the posting queue before continuing.');
      return null;
    }
    queue.activeId = head.id;
    queue.nextAt = 0;
    head.status = 'preparing';
    head.updated = Date.now();
    return head;
  });
  if (!draft) return;

  let opened, inspectEditor = false, mayHaveClicked = false;
  let status = 'posted', problem = '';
  try {
    await onStart();
    const account = await verifiedRedditUsername(draft.postingAccount);
    if (blocksAiComments(await readCommunityRules(draft.subreddit))) {
      throw new Error('The rules for r/'+draft.subreddit+' prohibit AI-written or automated comments.');
    }
    const previous = await previousComments(account, draft.createdUtc || 0);
    if (previous.has(draft.postId)) throw new Error('This account has already commented on the post.');
    const post = await readPost(draft.url);
    if (post.id !== draft.postId || post.locked) throw new Error('The original post changed or its comments are locked.');
    opened = await openPost(post.url, true);
    if (opened.post.locked) throw new Error('Comments are locked or archived on this post.');
    await send(opened.tab.id, 'voice:prepare', {postId:draft.postId});
    await verifiedRedditUsername(account, opened.tab.id);
    inspectEditor = true;
    await send(opened.tab.id, 'voice:fill', {text:draft.reply, postId:draft.postId});
    await store.updatePostingQueue(draft.id, (queue, head) => {
      if (queue.activeId !== draft.id || head?.status !== 'preparing' ||
          head.reply !== draft.reply || head.postingAccount !== draft.postingAccount) {
        throw new Error('The approved reply changed before submission.');
      }
      head.status = 'submitting';
      head.updated = Date.now();
    });
    mayHaveClicked = true;
    const receipt = await send(opened.tab.id, 'voice:submit', {text:draft.reply, username:account, postId:draft.postId});
    if (!receipt?.confirmed) throw new Error('Reddit did not confirm the submission.');
  } catch (error) {
    status = mayHaveClicked && !error.beforeClick ? 'uncertain' : 'draft';
    problem = error.message + (status === 'uncertain' ? ' Check the opened post before continuing.' : ' Nothing was submitted.');
  }
  try {
    await store.updatePostingQueue(draft.id, (queue, head) => {
      if (queue.activeId !== draft.id || queue.ids[0] !== draft.id) throw new Error('The active posting queue changed.');
      finishHead(queue, head, status, problem);
    });
  } finally {
    if (opened?.tab?.id && (status === 'posted' || !inspectEditor)) await browser.tabs.remove(opened.tab.id).catch(()=>{});
  }
}
