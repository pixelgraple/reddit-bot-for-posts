import {desktop} from './gpu-client.mjs';
import {verifiedRedditUsername} from './browser.mjs';

export const QUEUE_URL = 'https://beastai.net/myvoice/';
const ROUTE = 'myVoiceGpuRoute', PENDING = 'myVoicePendingGpu', SESSION = 'myVoiceQueueSession';
const USAGE_ACCOUNT = 'myVoiceQueueUsageAccount';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function selectedRoute(observed) {
  if (!globalThis.browser?.storage?.local) return 'auto';
  const saved = await browser.storage.local.get([ROUTE,PENDING]);
  if (saved[PENDING]) {
    try {
      const state = observed || await desktop('view');
      if (state.job.state === 'done' && state.mode === saved[PENDING]) {
        await selectPublic(false);
        return 'desktop';
      }
      if (state.job.state === 'error') await browser.storage.local.remove(PENDING);
    } catch { /* Keep the working route until the desktop is reachable. */ }
  }
  return saved[ROUTE] || 'auto';
}
export async function publicSelected(observed) {
  return await selectedRoute(observed) === 'public';
}
export function selectLocalOllama() {
  return browser.storage.local.set({[ROUTE]:'loopback', [PENDING]:null});
}
export function selectPublic(enabled) {
  return browser.storage.local.set({[ROUTE]: enabled ? 'public' : 'desktop', [PENDING]: null});
}
export function awaitDesktopSelection(mode) {
  return browser.storage.local.set({[PENDING]:mode});
}
async function session() {
  return navigator.locks.request(SESSION, async () => {
    let value = (await browser.storage.local.get(SESSION))[SESSION];
    if (!value) {
      value = 'mv1.' + Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
      await browser.storage.local.set({[SESSION]: value});
    }
    return value;
  });
}
async function api(path, token, method = 'GET', body) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(QUEUE_URL + 'v1/' + path, {method, headers, body:body ? JSON.stringify(body) : undefined,
    credentials:'omit', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer', signal:AbortSignal.timeout(12000)});
  let value;
  try { value = await response.json(); } catch { value = {}; }
  if (!response.ok) {
    const error = new Error(value.error || 'Public queue returned HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  return value;
}
export async function publicStatus(present = false) {
  return api('status', present ? await session() : null);
}
export async function usageAccount() {
  return (await browser.storage.local.get(USAGE_ACCOUNT))[USAGE_ACCOUNT] || '';
}
export async function shareUsageAccount(enabled) {
  if (!enabled) { await browser.storage.local.remove(USAGE_ACCOUNT); return ''; }
  const name = await verifiedRedditUsername();
  await browser.storage.local.set({[USAGE_ACCOUNT]:name});
  return name;
}
async function accountForOperation() {
  const wanted=await usageAccount();
  if (!wanted) return;
  try {
    const current=await verifiedRedditUsername(wanted);
    if (await usageAccount()===wanted) return current;
  } catch { /* Signed out, changed accounts or unable to check. Submit anonymously. */ }
}
export function queueDuration(value) {
  if (value == null) return 'Estimating';
  if (value > 0 && value < 1) return Math.round(value * 1000) + ' ms';
  return value >= 60 ? Math.floor(value / 60) + 'm ' + Math.round(value % 60) + 's' : Math.round(value * 10) / 10 + ' s';
}
export async function publicInference(request, onText, onQueue) {
  const [token,redditUsername] = await Promise.all([session(),accountForOperation()]);
  const body = {requestId:crypto.randomUUID(), request, ...(redditUsername ? {redditUsername} : {})};
  let job;
  try { job = await api('jobs', token, 'POST', body); }
  catch (error) {
    if (error.status) throw error;
    job = await api('jobs', token, 'POST', body);
  }
  const path = 'jobs/' + encodeURIComponent(job.id);
  const cancel = () => { api(path, token, 'DELETE').catch(() => {}); };
  globalThis.addEventListener?.('pagehide', cancel, {once:true});
  let text = '', cursor = 0, failedAt = 0, complete = false;
  const vectors = [];
  try {
    while (true) {
      if (job.state === 'queued') onQueue?.({position:job.position, etaSeconds:job.etaSeconds, waitSeconds:job.waitSeconds});
      if (job.state === 'failed') throw Error(job.error || 'The public GPU interrupted this request.');
      for (const p of job.packets) {
        if (typeof p.text === 'string') { text += p.text; onText?.(p.text); }
        if (Array.isArray(p.vector)) vectors.push(p.vector);
      }
      cursor = job.cursor;
      if (job.state === 'done') { complete = true; return request.action === 'embed' ? vectors : text.trim(); }
      for (;;) {
        try { job = await api(path + '?after=' + cursor, token); failedAt = 0; break; }
        catch (error) {
          if (error.status && error.status < 500) throw error;
          failedAt ||= Date.now();
          if (Date.now() - failedAt > 23000) throw Error('Lost contact with the public GPU queue.');
          await delay(650);
        }
      }
    }
  } finally {
    globalThis.removeEventListener?.('pagehide', cancel);
    if (!complete) cancel();
  }
}
