import './webextension.mjs';
import {openStore} from './storage.mjs';
import {cancelReply, deliverDueReply, enqueueReply, recoverInterrupted, setQueuePaused} from './posting.mjs';
import {cleanThreadComments, redditPostUrl} from './core.mjs';
import {fetchTopComments} from './browser.mjs';
import {readCommunityContext} from './community.mjs';
import {COMMENT_STYLE_KEY} from './comment-style.mjs';
import {generateReply} from './engine.mjs';
import {activeReference,referenceIdentity,refreshInstalledSheets,LIBRARY_KEY} from './personas.mjs';

const alarmName = 'my-voice-next-reply';
let alarmUpdate = Promise.resolve();
let delivering = false;

// Reloading the extension leaves existing Reddit documents in place. Reattach
// once per extension session without navigating tabs or restarting drafts.
async function reconnectOpenRedditTabs() {
  const key = 'openRedditTabsReconnected';
  if ((await browser.storage.session.get(key))[key]) return;
  const script = browser.runtime.getManifest().content_scripts.find(rule => rule.js.includes('reddit.js'));
  const tabs = await browser.tabs.query({url:script.matches});
  await Promise.allSettled(tabs.filter(tab => Number.isInteger(tab.id) && !tab.discarded)
    .map(tab => browser.scripting.executeScript({target:{tabId:tab.id},files:script.js})));
  await browser.storage.session.set({[key]:true});
}

reconnectOpenRedditTabs().catch(error => console.warn('My Voice could not reconnect Reddit tabs:',error.message));

// Serialize alarm changes so a cancellation in one window cannot erase the
// timer that another window just started. Only the head has a deadline.
function syncAlarm(store) {
  const reconcile = async () => {
    const queue = await store.get('postingQueue');
    const alarm = await browser.alarms.get(alarmName);
    if (queue?.activeId) {
      // Wake a replacement worker if Chrome stops during a submission.
      if (!alarm || alarm.scheduledTime <= Date.now()) {
        await browser.alarms.create(alarmName, {delayInMinutes:5});
      }
    } else if (queue?.ids.length && queue.nextAt && !queue.paused) {
      if (alarm?.scheduledTime !== queue.nextAt) await browser.alarms.create(alarmName, {when:queue.nextAt});
    } else if (alarm) {
      await browser.alarms.clear(alarmName);
    }
  };
  alarmUpdate = alarmUpdate.catch(()=>{}).then(reconcile);
  return alarmUpdate;
}

async function queueChanged(store) {
  await syncAlarm(store);
  await browser.runtime.sendMessage({type:'posting:changed'}).catch(()=>{});
}

const ready = openStore().then(async store => {
  await recoverInterrupted(store);
  await syncAlarm(store);
  return store;
});
const reportError = error => console.error('My Voice posting queue:', error.message);
ready.catch(reportError);
function notifyProfiles() {
  const channel = new BroadcastChannel('myvoice-profile-library');
  channel.postMessage('changed');
  channel.close();
}
let refreshing;
function updateProfiles() {
  refreshing ??= ready.then(store => refreshInstalledSheets(store,notifyProfiles)).finally(() => { refreshing = null; });
  return refreshing;
}
updateProfiles().catch(error => console.debug('My Voice profile download:',error.message));
browser.runtime.onStartup.addListener(() => { ready.then(syncAlarm).catch(reportError); });
browser.runtime.onInstalled.addListener(() => { ready.then(syncAlarm).catch(reportError); });

browser.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== alarmName) return;
  if (delivering) {
    ready.then(syncAlarm).catch(reportError);
    return;
  }
  delivering = true;
  (async () => {
    const store = await ready;
    try { await deliverDueReply(store, () => queueChanged(store)); }
    finally { await queueChanged(store); }
  })().catch(reportError).finally(() => { delivering = false; });
});

const commands = {
  'posting:add': (store, message) => enqueueReply(store, message),
  'posting:cancel': (store, message) => cancelReply(store, message.id),
  'posting:clear-items': (store, message) => store.clearReviewItems(message.drafts === true, message.queue === true),
  'posting:restore-cleared': store => store.restoreReviewItems(),
  'posting:pause': store => setQueuePaused(store, true),
  'posting:resume': store => setQueuePaused(store, false)
};

function redditTab(sender) {
  if (sender?.id !== browser.runtime.id || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)) return null;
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
    await browser.storage.session.set({[key]: {post, expires: Date.now()+120000}});
    return post.url;
  }
  const current = redditPostUrl(tab.url);
  const pending = (await browser.storage.session.get(key))[key];
  if (!pending) return false;
  if (pending.expires < Date.now()) {
    await browser.storage.session.remove(key);
    return false;
  }
  if (current?.id !== pending.post.id || current.subreddit.toLowerCase() !== pending.post.subreddit.toLowerCase()) return false;
  await browser.storage.session.remove(key);
  return true;
}

browser.tabs.onRemoved.addListener(tabId => {
  browser.storage.session.remove(intentKey(tabId)).catch(() => {});
});

async function inlineDraft(tabUrl, message, report) {
  const post = redditPostUrl(tabUrl);
  if (!post || post.id !== message.postId) throw new Error('MyVoice couldn’t match the open Reddit post. Try again.');
  report({stage:'reading-comments'});
  const discussion = fetchTopComments(post.url).then(ranked => {
    const comments = ranked.length ? ranked : cleanThreadComments(message.comments);
    report({stage:'comments',ranked:Boolean(ranked.length),excerpts:comments.map(text=>text.slice(0,240))});
    return comments;
  });
  const store = await ready;
  const [settings, library, community, comments] = await Promise.all([
    store.get('writingSettings'), store.get(LIBRARY_KEY), readCommunityContext(post.subreddit), discussion,
  ]);
  const source=activeReference(library);
  const learnedStyle=source ? null : await store.get(COMMENT_STYLE_KEY);
  const identity=referenceIdentity(source);
  const previous=message.identity===identity ? String(message.previous??'').slice(0,6000) : '';
  const result = await generateReply(store, {
    ...post, community, comments, title: String(message.title ?? '').slice(0, 1000),
    body: String(message.body ?? '').slice(0, 12000), media: String(message.media ?? '').slice(0, 20),
    flair: String(message.flair ?? '').slice(0, 200),
  }, settings ?? {}, undefined, learnedStyle, previous, report,source);
  return {reply:result.reply,commentsUsed:comments.length,identity};
}

// Only an extension content script in the top-level Reddit tab can request a
// draft. This channel has no command that queues or submits a comment.
browser.runtime.onConnect.addListener(port => {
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

browser.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'profiles:refresh' && sender.id === browser.runtime.id &&
      sender.url?.split(/[?#]/)[0] === browser.runtime.getURL('studio.html')) {
    updateProfiles().then(result => respond({ok:true,result}), error => respond({ok:false,error:error.message}));
    return true;
  }
  if (message?.type === 'voice:inline-open' || message?.type === 'voice:inline-claim') {
    const tab = redditTab(sender);
    if (!tab) return;
    inlineNavigation(message, tab).then(
      result => respond({ok:true, result}),
      error => respond({ok:false, error:error.message}),
    );
    return true;
  }
  if (!Object.hasOwn(commands, message?.type) || sender.id !== browser.runtime.id ||
      sender.url?.split(/[?#]/)[0] !== browser.runtime.getURL('studio.html')) return;
  (async () => {
    const store = await ready;
    const result = await commands[message.type](store, message);
    await queueChanged(store);
    return result;
  })().then(result => respond({ok:true,result}), error => respond({ok:false,error:error.message}));
  return true;
});

browser.action.onClicked.addListener(async tab=>{
  const url=new URL(browser.runtime.getURL('studio.html'));
  if(Number.isInteger(tab?.id))url.searchParams.set('source',String(tab.id));
  await browser.tabs.create({url:url.href});
});
