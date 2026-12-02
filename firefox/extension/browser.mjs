import {cleanThreadComments, redditPostUrl, THREAD_COMMENT_LIMIT} from './core.mjs';
import {COMMENT_SAMPLE_LIMIT} from './comment-style.mjs';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function send(tabId,type,extra={}) {
  let response;
  try {response=await browser.tabs.sendMessage(tabId,{type,...extra});}
  catch (error) {
    // A disconnected reply channel can mean the click already reached Reddit.
    // Never replay a submission, even if the destination tab is still open.
    if (type === 'voice:submit' || !/receiving end does not exist/i.test(error.message || '')) throw error;
    await browser.scripting.executeScript({target:{tabId},files:['reddit.js']});
    response=await browser.tabs.sendMessage(tabId,{type,...extra});
  }
  if(!response?.ok){
    const error = new Error(response?.error || 'The Reddit page did not respond.');
    error.beforeClick = response?.beforeClick === true;
    throw error;
  }
  return response.value;
}

export async function scanFeed(tabId,limit=30,onProgress=()=>{}) {
  const found=new Map();let sub='',singlePost=false;
  for(let round=0;round<8 && found.size<limit;round++){
    const result=await send(tabId,'voice:scan');sub=result.subreddit;singlePost=result.singlePost===true;
    for(const post of result.posts){
      const normalized=redditPostUrl(post.url,sub);
      if(normalized&&!found.has(normalized.id))found.set(normalized.id,{...post,...normalized});
    }
    onProgress(found.size,limit);
    if(singlePost||found.size>=limit)break;
    await send(tabId,'voice:scroll');await sleep(1400);
  }
  return {subreddit:sub,posts:[...found.values()].slice(0,limit),singlePost};
}

/** Check public account history back to the oldest post; abort if incomplete. */
export async function previousComments(username,oldestUtc,onProgress=()=>{}) {
  const clean=normalizeRedditUsername(username);
  if(!/^[A-Za-z0-9_-]{1,20}$/.test(clean))throw new Error('Enter a valid Reddit username to check for previous comments.');
  const ids=new Set();let after='';
  for(let page=0;page<30;page++){
    const {children,after:next}=await readCommentPage(clean,after,' The batch was stopped.');
    let minimum=Infinity;
    for(const child of children){const item=child?.data||{},match=String(item.link_id||'').match(/^t3_([a-z0-9]+)$/i);if(match)ids.add(match[1].toLowerCase());const created=Number(item.created_utc);if(created>0)minimum=Math.min(minimum,created);}
    onProgress(page+1,ids.size);
    after=next;
    if(!after || !children.length || (oldestUtc>0&&minimum<oldestUtc))return ids;
    await sleep(750);
  }
  throw new Error('The comment history is too long to verify completely. The batch was stopped to avoid duplicates.');
}

async function readCommentPage(username, after, suffix = '') {
  const url=new URL('/user/'+encodeURIComponent(username)+'/comments.json','https://www.reddit.com');
  url.searchParams.set('limit','100');
  url.searchParams.set('sort','new');
  url.searchParams.set('raw_json','1');
  if(after)url.searchParams.set('after',after);
  let response;
  try {response=await fetch(url,{credentials:'include',signal:AbortSignal.timeout(20000)});}
  catch {throw new Error('Could not check your Reddit comment history.'+suffix);}
  if(!response.ok)throw new Error(`Reddit did not allow the comment-history check (HTTP ${response.status}).`+suffix);
  let listing;
  try {listing=await response.json();}
  catch {throw new Error('Reddit returned an unreadable comment history.'+suffix);}
  const children=listing?.data?.children;
  if(!Array.isArray(children))throw new Error('Reddit returned an incomplete comment history.'+suffix);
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
  const extensionPage = !origin || origin.startsWith('moz-extension://') || origin.startsWith('chrome-extension://');
  if (!extensionPage && !['https://www.reddit.com', 'https://old.reddit.com', 'https://reddit.com'].includes(origin)) {
    return {error: 'The selected tab has left Reddit. Open a Reddit tab and check again.'};
  }
  const url = new URL('/api/me.json?raw_json=1', extensionPage ? 'https://www.reddit.com' : origin);
  let response;
  try {
    response = await fetch(url, {credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12000)});
  } catch {
    return {error: 'Could not reach Reddit to check your account. Open Reddit in this browser profile and check again.'};
  }
  const signedOut = 'Reddit reports that you are signed out. Sign in to Reddit in this browser profile and check again.';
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
    const tabs = await browser.tabs.query({currentWindow: true, url: redditTabPatterns});
    tabId = (tabs.find(item => item.active) || tabs[0])?.id;
  }
  let session;
  if (tabId) {
    try {
      const [frame] = await browser.scripting.executeScript({target: {tabId}, func: readRedditSession});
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

export async function waitForPost(tabId,timeout=30000) {
  const started=Date.now();let last='The post is loading.';
  while(Date.now()-started<timeout){
    try{return await send(tabId,'voice:post');}catch(error){last=error.message;await sleep(700);}
  }
  throw new Error(last);
}

function postJsonUrl(post) {
  const endpoint=new URL(`https://www.reddit.com/r/${post.subreddit}/comments/${post.id}/.json`);
  endpoint.searchParams.set('raw_json','1');endpoint.searchParams.set('limit',String(THREAD_COMMENT_LIMIT+6));endpoint.searchParams.set('depth','1');endpoint.searchParams.set('sort','top');
  return endpoint;
}

function topLevelComments(listings,post) {
  const original=listings?.[0]?.data?.children?.[0], comments=listings?.[1]?.data?.children;
  if(original?.kind!=='t3' || original.data?.id!==post.id || original.data?.subreddit?.toLowerCase()!==post.subreddit.toLowerCase() || !Array.isArray(comments))return [];
  return cleanThreadComments(comments.filter(comment=>comment?.kind==='t1' && comment.data?.parent_id==='t3_'+post.id &&
    !comment.data.stickied && String(comment.data.author).toLowerCase()!=='automoderator').map(comment=>comment.data.body));
}

/** Read the post and its ranked top-level comments in the same request. */
export async function fetchPostData(url) {
  const post=redditPostUrl(url);if(!post)throw new Error('Invalid Reddit post link.');
  const response=await fetch(postJsonUrl(post),{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(25000)});
  if(response.status===429){const error=new Error('Reddit is rate-limiting requests. Wait a little before retrying.');error.rateLimited=true;throw error;}
  if(!response.ok)throw new Error(`Reddit returned HTTP ${response.status} for this post.`);
  const listing=await response.json(),child=listing?.[0]?.data?.children?.[0],data=child?.data;
  if(child?.kind!=='t3'||!data||String(data.id).toLowerCase()!==post.id||String(data.subreddit).toLowerCase()!==post.subreddit.toLowerCase()||typeof data.locked!=='boolean')throw new Error('Reddit returned incomplete post information.');
  if(data.removed_by_category || data.selftext==='[removed]' || data.selftext==='[deleted]'){const error=new Error('This post has been removed or is unavailable.');error.unavailable=true;throw error;}
  const canonical=redditPostUrl(data.permalink||post.url,post.subreddit)||post;
  const media=data.is_gallery ? 'gallery' : data.is_video ? 'video'
    : ['image','link'].includes(data.post_hint) ? data.post_hint : '';
  const flair=String(data.link_flair_text||'').trim().slice(0,200);
  return {...canonical,title:String(data.title||'').trim().slice(0,1000),body:String(data.selftext||'').trim(),
    media,flair,comments:topLevelComments(listing,post),locked:data.locked||data.archived===true,createdUtc:Number(data.created_utc)||0};
}

export async function fetchTopComments(url) {
  const post=redditPostUrl(url);
  if(!post)return [];
  const endpoint=postJsonUrl(post);
  try {
    const response=await fetch(endpoint,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(6500)});
    if(!response.ok)return [];
    const listings=await response.json();
    return topLevelComments(listings,post);
  } catch {
    return [];
  }
}

/** Prefer the post data endpoint; fall back to the visible Reddit page if needed. */
export async function readPost(url,onProgress=()=>{}) {
  try{return await fetchPostData(url);}catch(error){
    if(error.rateLimited||error.unavailable)throw error;
    onProgress('Reddit’s post data was unavailable; waiting for the post page…');
    let opened;
    try {opened=await openPost(url,false,60000);return opened.post;}
    catch {throw new Error('Could not read this Reddit post. Open it in Reddit and try again.');}
    finally {if(opened?.tab?.id)await browser.tabs.remove(opened.tab.id).catch(()=>{});}
  }
}

export async function openPost(url,active=false,timeout=60000) {
  const parsed=redditPostUrl(url);if(!parsed)throw new Error('Invalid Reddit post link.');
  const tab=await browser.tabs.create({url:parsed.url,active});
  try {
    const post = await waitForPost(tab.id, timeout);
    if (post.id !== parsed.id) throw new Error('Reddit opened a different post.');
    return {tab, post};
  } catch (error) {
    await browser.tabs.remove(tab.id).catch(()=>{});
    throw error;
  }
}
