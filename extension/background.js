import {openStore} from './storage.mjs';
import {cleanThreadComments, redditPostUrl} from './core.mjs';
import {fetchTopComments} from './browser.mjs';
import {readCommunityContext} from './community.mjs';
import {COMMENT_STYLE_KEY} from './comment-style.mjs';
import {generateReply} from './engine.mjs';

// Reloading the extension leaves existing Reddit documents in place. Reattach
// once per extension session without navigating tabs or restarting drafts.
async function reconnectOpenRedditTabs() {
  const key = 'openRedditTabsReconnected';
  if ((await chrome.storage.session.get(key))[key]) return;
  const script = chrome.runtime.getManifest().content_scripts.find(rule => rule.js.includes('reddit.js'));
  const tabs = await chrome.tabs.query({url:script.matches});
  await Promise.allSettled(tabs.filter(tab => Number.isInteger(tab.id) && !tab.discarded)
    .map(tab => chrome.scripting.executeScript({target:{tabId:tab.id},files:script.js})));
  await chrome.storage.session.set({[key]:true});
}

function reconnect() {
  return reconnectOpenRedditTabs().catch(error => console.warn('Reddit Bot for Posts could not reconnect Reddit tabs:',error.message));
}

chrome.runtime.onStartup.addListener(reconnect);
self.addEventListener('activate', event => event.waitUntil(reconnect()));

const ready = openStore();
ready.catch(error => console.error('Reddit Bot for Posts could not open its local data:',error.message));

function redditTab(sender) {
  if (sender?.id !== chrome.runtime.id || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return null;
  try {
    const url = new URL(sender.url);
    // Reddit can change routes without reloading the content script. Use
    // the sender URL for its origin and the tab URL for the current route.
    return ['https://www.reddit.com', 'https://reddit.com'].includes(url.origin) ? sender.tab : null;
  } catch {
    return null;
  }
}

const intentKey = tabId => 'inline-draft:' + tabId;
async function inlineNavigation(message, tab) {
  const key = intentKey(tab.id);
  if (message.type === 'voice:inline-open') {
    const post = redditPostUrl(message.url);
    if (!post) throw new Error('This Reddit post link is unavailable.');
    await chrome.storage.session.set({[key]: {post, expires: Date.now()+120000}});
    return post.url;
  }
  const current = redditPostUrl(tab.url);
  const pending = (await chrome.storage.session.get(key))[key];
  if (!pending) return false;
  if (pending.expires < Date.now()) {
    await chrome.storage.session.remove(key);
    return false;
  }
  if (current?.id !== pending.post.id || current.subreddit.toLowerCase() !== pending.post.subreddit.toLowerCase()) return false;
  await chrome.storage.session.remove(key);
  return true;
}

chrome.tabs.onRemoved.addListener(tabId => {
  chrome.storage.session.remove(intentKey(tabId)).catch(() => {});
});

async function inlineDraft(tabUrl, message, report) {
  const post = redditPostUrl(tabUrl);
  if (!post || post.id !== message.postId) throw new Error('Reddit Bot for Posts couldn’t match the open Reddit post. Try again.');
  report({stage:'reading-comments'});
  const discussion = fetchTopComments(post.url).then(ranked => {
    const comments = ranked.length ? ranked : cleanThreadComments(message.comments);
    report({stage:'comments',ranked:Boolean(ranked.length),excerpts:comments.map(text=>text.slice(0,240))});
    return comments;
  });
  const store = await ready;
  const [settings, learnedStyle, community, comments] = await Promise.all([
    store.get('writingSettings'), store.get(COMMENT_STYLE_KEY), readCommunityContext(post.subreddit),
    discussion,
  ]);
  const result = await generateReply(store, {
    ...post, community, comments, title: String(message.title ?? '').slice(0, 1000),
    body: String(message.body ?? '').slice(0, 12000), media: String(message.media ?? '').slice(0, 20),
    flair: String(message.flair ?? '').slice(0, 200),
  }, settings ?? {}, undefined, learnedStyle, String(message.previous ?? '').slice(0, 6000), report);
  return {reply:result.reply,commentsUsed:comments.length};
}

// Keep a draft request tied to the top-level Reddit tab that opens the editor.
chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'voice:inline-draft') return;
  const tab = redditTab(port.sender);
  if (!tab) { port.disconnect(); return; }
  let started = false, connected = true;
  port.onDisconnect.addListener(() => { connected = false; });
  port.onMessage.addListener(message => {
    if (started || message?.type !== 'draft') return;
    started = true;
    const respond = data => {
      if (!connected) return;
      try { port.postMessage(data); }
      catch { connected = false; }
    };
    inlineDraft(tab.url, message, event => respond({type:'progress',event})).then(
      result => respond({ok:true, ...result}),
      error => respond({ok:false, error:error.message}),
    );
  });
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'voice:inline-open' || message?.type === 'voice:inline-claim') {
    const tab = redditTab(sender);
    if (!tab) return;
    inlineNavigation(message, tab).then(
      result => respond({ok:true, result}),
      error => respond({ok:false, error:error.message}),
    );
    return true;
  }
});

chrome.action.onClicked.addListener(async tab=>{
  const url=new URL(chrome.runtime.getURL('studio.html'));
  if(Number.isInteger(tab?.id))url.searchParams.set('source',String(tab.id));
  await chrome.tabs.create({url:url.href});
});
