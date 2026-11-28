import {cleanThreadComments, redditPostUrl, THREAD_COMMENT_LIMIT} from './core.mjs';
import {COMMENT_SAMPLE_LIMIT} from './comment-style.mjs';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function readCommentPage(username, after) {
  const url=new URL('/user/'+encodeURIComponent(username)+'/comments.json','https://www.reddit.com');
  url.searchParams.set('limit','100');
  url.searchParams.set('sort','new');
  url.searchParams.set('raw_json','1');
  if(after)url.searchParams.set('after',after);
  let response;
  try {response=await fetch(url,{credentials:'include',signal:AbortSignal.timeout(20000)});}
  catch {throw new Error('Could not check your Reddit comment history.');}
  if(!response.ok)throw new Error(`Reddit did not allow the comment-history check (HTTP ${response.status}).`);
  let listing;
  try {listing=await response.json();}
  catch {throw new Error('Reddit returned an unreadable comment history.');}
  const children=listing?.data?.children;
  if(!Array.isArray(children))throw new Error('Reddit returned an incomplete comment history.');
  return {children,after:String(listing.data.after||'')};
}

export async function recentAuthoredComments(username, accept, onProgress = () => {}) {
  const clean=normalizeRedditUsername(username);
  if(!/^[A-Za-z0-9_-]{1,20}$/.test(clean))throw new Error('Sign in to Reddit to learn from your comments.');
  const samples=[], seen=new Set(), cursors=new Set();
  let after='';
  for(let page=1;page<=4;page++){
    const {children,after:next}=await readCommentPage(clean,after);
    for(const child of children){
      const item=child?.data;
      if(child?.kind!=='t1' || String(item?.author||'').toLowerCase()!==clean.toLowerCase())continue;
      const id=String(item.name || 't1_'+(item.id||'')).toLowerCase();
      const postId=String(item.link_id||'').match(/^t3_([a-z0-9]+)$/i)?.[1]?.toLowerCase();
      if(!/^t1_[a-z0-9]+$/.test(id) || seen.has(id) || !postId || typeof item.body!=='string')continue;
      seen.add(id);
      const comment={postId,body:item.body.slice(0,6000)};
      if(accept(comment))samples.push(comment);
      if(samples.length===COMMENT_SAMPLE_LIMIT)break;
    }
    onProgress(page,samples.length);
    if(samples.length===COMMENT_SAMPLE_LIMIT || !next || !children.length || cursors.has(next) || page===4)break;
    cursors.add(next);
    after=next;
    await sleep(750);
  }
  return samples;
}

function normalizeRedditUsername(value) {
  return String(value ?? '').trim().replace(/^\/?u\//i, '').trim();
}

// Chrome also runs this function in the isolated world of a Reddit tab. Keep it
// self-contained and return only the handle, never the full account response.
async function readRedditSession() {
  const origin = globalThis.location?.origin;
  const extensionPage = !origin || origin.startsWith('chrome-extension://');
  if (!extensionPage && !['https://www.reddit.com', 'https://old.reddit.com', 'https://reddit.com'].includes(origin)) {
    return {error: 'The selected tab has left Reddit. Open a Reddit tab and check again.'};
  }
  const url = new URL('/api/me.json?raw_json=1', extensionPage ? 'https://www.reddit.com' : origin);
  let response;
  try {
    response = await fetch(url, {credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000)});
  } catch {
    return {error: 'Could not reach Reddit to check your account. Open Reddit in this Chrome profile and check again.'};
  }
  const signedOut = 'Reddit reports that you are signed out. Sign in to Reddit in this Chrome profile and check again.';
  if (response.status === 401) return {error: signedOut};
  if (response.status === 429) return {error: 'Reddit has limited account checks. Wait a little before checking again.'};
  if (!response.ok) return {error: `Reddit declined the account check (HTTP ${response.status}). Open Reddit and check again.`};

  const unreadable = 'Reddit returned an unreadable account response. Open Reddit and check again.';
  let payload;
  try { payload = await response.json(); } catch { return {error: unreadable}; }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || payload.error || (payload.kind && payload.kind !== 't2')) {
    return {error: unreadable};
  }
  // /api/me.json usually returns {kind: "t2", data: {name}}. Some responses
  // expose the account directly. Anonymous responses may contain only features.
  const account = Object.hasOwn(payload, 'data') ? payload.data : payload;
  if (account === null) return {error: signedOut};
  if (!account || typeof account !== 'object' || Array.isArray(account)) return {error: unreadable};
  if (typeof account.name === 'string' && /^[A-Za-z0-9_-]{1,20}$/.test(account.name)) return {name: account.name};
  const guest = !payload.kind && !account.name && (Object.hasOwn(account, 'features') || !Object.keys(account).length);
  return {error: guest ? signedOut : unreadable};
}

const redditTabPatterns = ['https://www.reddit.com/*', 'https://old.reddit.com/*', 'https://reddit.com/*'];

export class RedditAccountError extends Error {}

export async function verifiedRedditUsername(expected = '', tabId = 0) {
  const wanted = normalizeRedditUsername(expected);
  if (wanted && !/^[A-Za-z0-9_-]{1,20}$/.test(wanted)) throw new RedditAccountError('Enter a valid Reddit username or leave it blank to detect your account.');
  if (!tabId) {
    const tabs = await chrome.tabs.query({currentWindow: true, url: redditTabPatterns});
    tabId = (tabs.find(item => item.active) || tabs[0])?.id;
  }
  let session;
  if (tabId) {
    try {
      const [frame] = await chrome.scripting.executeScript({target: {tabId}, func: readRedditSession});
      session = frame?.result;
    } catch {
      throw new RedditAccountError('Could not check the account in the Reddit tab. Wait for Reddit to load and check again.');
    }
  } else {
    session = await readRedditSession();
  }
  if (!session?.name) throw new RedditAccountError(session?.error || 'Could not verify the signed-in Reddit account. Check again.');
  if (wanted && session.name.toLowerCase() !== wanted.toLowerCase()) {
    throw new RedditAccountError(`Reddit is signed in as u/${session.name}, but you selected u/${wanted}. Check the account again before posting.`);
  }
  return session.name;
}

function postJsonUrl(post,limit=1) {
  const endpoint=new URL(`https://www.reddit.com/r/${post.subreddit}/comments/${post.id}/.json`);
  endpoint.searchParams.set('raw_json','1');endpoint.searchParams.set('limit',String(limit));endpoint.searchParams.set('depth','1');
  return endpoint;
}

export async function fetchTopComments(url) {
  const post=redditPostUrl(url);
  if(!post)return [];
  const endpoint=postJsonUrl(post,THREAD_COMMENT_LIMIT+6);
  endpoint.searchParams.set('sort','top');
  try {
    const response=await fetch(endpoint,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(6500)});
    if(!response.ok)return [];
    const listings=await response.json();
    const original=listings?.[0]?.data?.children?.[0];
    const comments=listings?.[1]?.data?.children;
    if(original?.kind!=='t3'||original.data?.id!==post.id||
       original.data?.subreddit?.toLowerCase()!==post.subreddit.toLowerCase()||!Array.isArray(comments))return [];
    const parent='t3_'+post.id;
    return cleanThreadComments(comments.filter(comment=>comment?.kind==='t1'&&
      comment.data?.parent_id===parent&&!comment.data.stickied).map(comment=>comment.data.body));
  } catch {
    return [];
  }
}
