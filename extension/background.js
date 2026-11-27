import {openStore} from './storage.mjs';
import {cancelReply, deliverDueReply, enqueueReply, recoverInterrupted, setQueuePaused} from './posting.mjs';

const alarmName = 'my-voice-next-reply';
let alarmUpdate = Promise.resolve();
let delivering = false;

// Serialize alarm changes so a cancellation in one window cannot erase the
// timer that another window just started. Only the head has a deadline.
function syncAlarm(store) {
  const reconcile = async () => {
    const queue = await store.get('postingQueue');
    const alarm = await chrome.alarms.get(alarmName);
    if (queue?.activeId) {
      // Wake a replacement worker if Chrome stops during a submission.
      if (!alarm || alarm.scheduledTime <= Date.now()) {
        await chrome.alarms.create(alarmName, {delayInMinutes:5});
      }
    } else if (queue?.ids.length && queue.nextAt && !queue.paused) {
      if (alarm?.scheduledTime !== queue.nextAt) await chrome.alarms.create(alarmName, {when:queue.nextAt});
    } else if (alarm) {
      await chrome.alarms.clear(alarmName);
    }
  };
  alarmUpdate = alarmUpdate.catch(()=>{}).then(reconcile);
  return alarmUpdate;
}

async function queueChanged(store) {
  await syncAlarm(store);
  await chrome.runtime.sendMessage({type:'posting:changed'}).catch(()=>{});
}

const ready = openStore().then(async store => {
  await recoverInterrupted(store);
  await syncAlarm(store);
  return store;
});
const reportError = error => console.error('My Voice posting queue:', error.message);
ready.catch(reportError);
chrome.runtime.onStartup.addListener(() => { ready.then(syncAlarm).catch(reportError); });
chrome.runtime.onInstalled.addListener(() => { ready.then(syncAlarm).catch(reportError); });

chrome.alarms.onAlarm.addListener(alarm => {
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
  'posting:pause': store => setQueuePaused(store, true),
  'posting:resume': store => setQueuePaused(store, false)
};
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!Object.hasOwn(commands, message?.type) || sender.id !== chrome.runtime.id ||
      sender.url?.split(/[?#]/)[0] !== chrome.runtime.getURL('studio.html')) return;
  (async () => {
    const store = await ready;
    await commands[message.type](store, message);
    await queueChanged(store);
  })().then(() => respond({ok:true}), error => respond({ok:false,error:error.message}));
  return true;
});

chrome.action.onClicked.addListener(async tab=>{
  const url=new URL(chrome.runtime.getURL('studio.html'));
  if(Number.isInteger(tab?.id))url.searchParams.set('source',String(tab.id));
  await chrome.tabs.create({url:url.href});
});
