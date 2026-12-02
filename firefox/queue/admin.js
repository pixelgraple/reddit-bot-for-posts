import {clearHistory, showHistory} from './history.js';
import {setupModeration} from './moderation.js';

const el = id => document.getElementById(id);
const number = new Intl.NumberFormat();
const dateTime = new Intl.DateTimeFormat(undefined, {dateStyle:'medium',timeStyle:'short'});
const refreshSeconds = 5;
const signInButton = el('signin-form').querySelector('button');
const sessionChanges = new BroadcastChannel('myvoice-admin-session');
let page = 1, signedIn = false, generation = 0, controller, timer;
function takeCode() {
  const code = location.hash.slice(1);
  if (!/^[A-Z2-7]{24}$/i.test(code)) return '';
  history.replaceState(null, '', location.pathname + location.search);
  return code;
}
const initialCode = takeCode();

function status(message) { el('status').textContent = message; }
function stop() {
  generation++;
  clearTimeout(timer);
  controller?.abort();
}
async function api(path, options = {}) {
  const res = await fetch(path, {credentials:'same-origin', cache:'no-store', ...options});
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.error || 'The server could not complete the request.'), {status:res.status});
  return body;
}
const post = (path, body) => api(path, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
const moderation = setupModeration(post, refresh, () => lock('Your session ended. Open My Voice Admin to sign in again.'));
function lock(message = '', keepCode = false) {
  stop();
  signedIn = false;
  el('report').hidden = true;
  el('report').setAttribute('aria-busy','false');
  el('logout').hidden = true;
  el('access-link').hidden = true;
  el('signin').hidden = false;
  el('people').replaceChildren(); el('online-list').replaceChildren();
  for (const key of ['identities','tokens','drafts','avg-wait','wait-samples','online-browsers','online-ips','online-note','page','meter-note','since','empty-people']) el(key).textContent = '';
  if (!keepCode) el('code').value = '';
  el('search').value = ''; el('range').value = 'all';
  el('activity').open = false;
  clearHistory(); page = 1;
  moderation.clear();
  status(message);
}
function cell(text, tag = 'td') {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}
function duration(value) {
  if (value == null || !Number.isFinite(value)) return '—';
  if (value < 1) return Math.round(value * 1000) + ' ms';
  if (value < 60) return (Math.round(value * 10) / 10) + ' s';
  const seconds = Math.round(value);
  return Math.floor(seconds / 60) + 'm ' + (seconds % 60) + 's';
}
function paintOnline(data) {
  el('online-browsers').textContent = number.format(data.total);
  el('online-ips').textContent = number.format(data.distinctIps);
  const rows = document.createDocumentFragment();
  for (const browser of data.browsers) {
    const tr = document.createElement('tr');
    const label = cell(browser.browserLabel, 'th'); label.scope = 'row';
    const age = browser.secondsAgo < 2 ? 'Just now' : browser.secondsAgo + ' seconds ago';
    const activity = {queued:'Waiting', running:'Generating', 'checking in':'Checking in'}[browser.activity] || 'Active';
    tr.append(label, cell(browser.ipAddress || 'Not recorded yet'), cell(activity), cell(age));
    rows.append(tr);
  }
  el('online-list').replaceChildren(rows);
  const notes = [];
  if (!data.total) notes.push('No browsers are checking in right now.');
  if (data.unknownIps) notes.push(number.format(data.unknownIps) + (data.unknownIps === 1 ? ' browser has' : ' browsers have') + ' no recorded IP address yet.');
  if (data.total > data.browsers.length) notes.push('Showing the ' + number.format(data.browsers.length) + ' most recent browsers.');
  el('online-note').textContent = notes.join(' ');
}
function paint(data) {
  const summary = data.summary;
  el('identities').textContent = number.format(summary.identities);
  el('tokens').textContent = number.format(summary.tokens);
  el('drafts').textContent = number.format(summary.drafts);
  el('avg-wait').textContent = duration(data.queueWait.averageSeconds);
  el('wait-samples').textContent = number.format(data.queueWait.count) + (data.queueWait.count === 1 ? ' started request' : ' started requests');
  const rows = document.createDocumentFragment();
  for (const person of data.people) {
    const tr = document.createElement('tr');
    const label = person.redditUsername ? 'u/' + person.redditUsername : 'Browser ' + person.browserLabel;
    const name = cell(label, 'th'); name.scope = 'row'; name.className = person.redditUsername ? 'named' : 'anon';
    name.append(moderation.personAction(person, label));
    const ip = cell(person.ipAddress || '—');
    if (person.ipLastSeen) ip.title = 'Last recorded ' + dateTime.format(person.ipLastSeen * 1000);
    const total = cell(number.format(person.tokens) + (person.incomplete ? ' *' : ''));
    if (person.incomplete) total.title = number.format(person.incomplete) + ' finished operations have incomplete token counts.';
    tr.append(name, ip, cell(number.format(person.drafts)), cell(number.format(person.inputTokens)),
      cell(number.format(person.outputTokens)), total, cell(dateTime.format(person.lastActive * 1000)));
    rows.append(tr);
  }
  el('people').replaceChildren(rows);
  el('empty-people').hidden = Boolean(data.people.length);
  el('empty-people').textContent = el('search').value ? 'No matching usernames or browser IDs in this period.' : 'No shared GPU activity in this period.';
  const notes = [];
  if (summary.incomplete) notes.push('* The worker returned incomplete token counts for ' + number.format(summary.incomplete) + (summary.incomplete === 1 ? ' finished request.' : ' finished requests.') + ' Totals include the counts received.');
  if (summary.pending) notes.push(number.format(summary.pending) + (summary.pending === 1 ? ' request is' : ' requests are') + ' still in progress. Final counts appear after completion.');
  el('meter-note').hidden = !notes.length;
  el('meter-note').textContent = notes.join(' ');
  page = data.page; el('page').textContent = 'Page ' + number.format(page) + ' of ' + number.format(data.pages);
  el('prev').disabled = page <= 1; el('next').disabled = page >= data.pages;
  el('since').textContent = 'Usage recording began ' + dateTime.format(data.trackingSince * 1000) + '. Times are local.';
}
async function refresh() {
  stop();
  const request = generation;
  const active = new AbortController();
  controller = active;
  const deadline = setTimeout(() => active.abort(), 10000);
  const range = el('range').value, query = new URLSearchParams({range, page:String(page)});
  const search = el('search').value.trim();
  try {
    el('report').setAttribute('aria-busy','true');
    const options = search ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({q:search})} : {};
    const [data, bans, online] = await Promise.all([
      api('api/people?' + query, {...options, signal:active.signal}),
      api('api/bans?page=' + moderation.page, {signal:active.signal}),
      api('api/online', {signal:active.signal}),
    ]);
    if (request !== generation) return;
    paint(data);
    paintOnline(online);
    moderation.paint(bans);
    signedIn = true; el('signin').hidden = true; el('report').hidden = false; el('logout').hidden = false;
    el('access-link').hidden = false;
    if (el('activity').open) {
      const usage = await api('api/history?range=' + (range === 'all' ? '30d' : range), {signal:active.signal});
      if (request !== generation) return;
      showHistory(usage);
    }
    status('Updated ' + new Date().toLocaleTimeString() + ' · Refreshes every ' + refreshSeconds + ' seconds');
  } catch (err) {
    if (request !== generation) return;
    if (err.status === 401) { lock(signedIn ? 'Your session ended. Open My Voice Admin to sign in again.' : '', !signedIn); return; }
    if (!signedIn) el('signin').hidden = false;
    status(signedIn ? 'Refresh interrupted. Showing the last received report.' : 'Could not reach the usage service. Try again shortly.');
  } finally {
    clearTimeout(deadline);
    if (request === generation) {
      el('report').setAttribute('aria-busy','false');
      if (!document.hidden) timer = setTimeout(refresh, refreshSeconds * 1000);
    }
  }
}
async function login(code) {
  stop();
  const serial = generation;
  signInButton.disabled = true; status('Signing in…');
  try {
    await post('login', {code});
    sessionChanges.postMessage('changed');
    if (serial !== generation) return;
    el('code').value = '';
    await refresh();
  } catch (err) {
    if (serial === generation) { lock(err.status === 403 ? err.message : 'Sign-in could not be completed. Try again.'); el('code').focus(); }
  } finally { signInButton.disabled = false; }
}
el('signin-form').addEventListener('submit', event => {event.preventDefault(); login(el('code').value);});
el('logout').addEventListener('click', async () => {
  stop(); el('logout').disabled = true;
  try { await post('logout', {}); lock('Signed out.'); sessionChanges.postMessage('changed'); }
  catch (err) { if (err.status === 401) lock('Signed out.'); else status('Could not sign out. Check the connection and retry.'); }
  finally { el('logout').disabled = false; }
});
el('range').addEventListener('change', () => {page = 1; clearHistory(); refresh();});
el('search').addEventListener('input', () => {page = 1; stop(); timer = setTimeout(refresh, 240);});
el('prev').addEventListener('click', () => {page--; refresh();});
el('next').addEventListener('click', () => {page++; refresh();});
el('refresh').addEventListener('click', refresh);
el('activity').addEventListener('toggle', () => {if (el('activity').open && signedIn) refresh();});
function checkVisibleSession() {
  if (signInButton.disabled || el('logout').disabled) return;
  if (!document.hidden) refresh();
  else if (signedIn) stop();
}
document.addEventListener('visibilitychange', checkVisibleSession);
sessionChanges.addEventListener('message', checkVisibleSession);
window.addEventListener('pagehide', () => {lock(); el('signin').hidden = true;});
window.addEventListener('pageshow', event => {if (event.persisted) refresh();});
window.addEventListener('hashchange', () => {const code = takeCode(); if (code) login(code);});
if (initialCode) login(initialCode); else refresh();
