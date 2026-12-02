const byId = id => document.getElementById(id);
const numbers = new Intl.NumberFormat();
const set = (id,value) => { const el=byId(id); if (el.textContent!==String(value)) el.textContent=value; };
const count = value => value==null?'—':numbers.format(value);
function duration(seconds) {
  if (seconds==null) return '—';
  if (seconds>0 && seconds<1) return Math.max(1,Math.round(seconds*1000))+' ms';
  if (seconds<60) return Number(seconds.toFixed(1))+' s';
  const total=Math.round(seconds);
  return Math.floor(total/60)+'m '+total%60+'s';
}
function make(tag,text,cls) {
  const el=document.createElement(tag);
  if (cls) el.className=cls;
  if (text!==undefined) el.textContent=text;
  return el;
}
let received=null, workerKey='';
let stream=null, controller=null, timer, watchdog, generation=0, retry=1200;
function renderQueue(q) {
  set('users',count(q.onlineUsers)); set('waiting',count(q.waiting)); set('slots',q.running+' / '+q.capacity);
  set('eta',q.nextWaitSeconds==null?(q.capacity?'Estimating':'Offline'):duration(q.nextWaitSeconds));
  set('waiting-note', q.waitingUsers ? 'From '+count(q.waitingUsers)+(q.waitingUsers===1?' browser':' browsers') : 'Across all shared GPUs');
  const last=q.lastDraft||{};
  set('last-note',q.lastDraft?'':'Timings appear after the first completed draft.');
  for (const [id,key] of [['wait-time','waitSeconds'],['load','modelLoadSeconds'],['first','firstTextSeconds'],['duration','runSeconds']]) set(id,duration(last[key]));
  const key=JSON.stringify(q.workers);
  if (workerKey===key) return;
  workerKey=key;
  const box=byId('workers'); box.replaceChildren();
  for (const w of q.workers) {
    const row=make('div',undefined,'worker'), line=make('div',undefined,'worker-top');
    const status=!w.online?'Offline':w.busy?'Busy':'Available';
    const state=make('span',status,'worker-state'); state.dataset.state=status.toLowerCase();
    line.append(make('strong',w.name),state);
    row.append(line,make('p',w.online?[(w.warm?'Model warm':'Model not resident'),(w.vramBytes/2**30).toFixed(1)+' GiB in VRAM'].join(' · '):'Waiting for the worker to reconnect.'));
    box.append(row);
  }
  if (!q.workers.length) box.append(make('p','No GPUs are registered.'));
}

function paint(data) {
  if (!data?.queue || !Array.isArray(data.queue.workers)) throw Error('Invalid queue snapshot');
  received=data.queue;
  renderQueue(received);
}
function connection(label,state,stale=false) {
  set('connection',label); byId('connection').dataset.state=state;
  const note=byId('stale'); note.hidden=!stale;
  if (stale) note.textContent=received?'Connection interrupted. Showing the last received figures.':'Waiting for a connection to the queue.';
}
function stop() {
  generation++; clearTimeout(timer); clearTimeout(watchdog);
  stream?.close(); stream=null; controller?.abort(); controller=null;
}
function listen() {
  stop();
  if (document.hidden) return;
  if (!navigator.onLine) { connection('Offline','down',true); return; }
  const n=generation;
  connection('Connecting','waiting');
  function heartbeat() {
    retry=1200; clearTimeout(watchdog); connection('Live','live');
    watchdog=setTimeout(()=>recover(),23000);
  }
  async function recover() {
    if (n!==generation) return;
    clearTimeout(watchdog); stream?.close(); stream=null;
    controller?.abort(); controller=new AbortController();
    const local=controller, timeout=setTimeout(()=>local.abort(),7000);
    connection('Reconnecting','waiting',true);
    try {
      const response=await fetch('v1/dashboard',{cache:'no-store',signal:local.signal});
      if (!response.ok) throw Error('Dashboard unavailable');
      const data=await response.json();
      if(n===generation) { paint(data); connection('Refreshing','waiting'); }
    } catch { if(n===generation) connection('Reconnecting','down',true); }
    finally {
      clearTimeout(timeout);
      if(n===generation) { timer=setTimeout(listen,retry); retry=Math.min(12000,retry*2); }
    }
  }
  if (!window.EventSource) { recover(); return; }
  stream=new EventSource('v1/dashboard/stream');
  watchdog=setTimeout(recover,6500);
  stream.addEventListener('snapshot',event=>{
    if(n!==generation) return;
    try { paint(JSON.parse(event.data)); heartbeat(); } catch { recover(); }
  });
  stream.addEventListener('pulse',()=>{if(n===generation) heartbeat();});
  stream.onerror=recover;
}
document.addEventListener('visibilitychange',listen);
window.addEventListener('online',listen);
window.addEventListener('offline',()=>{stop();connection('Offline','down',true);});
window.addEventListener('pagehide',stop);
window.addEventListener('pageshow',listen);
