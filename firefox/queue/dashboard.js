const byId = id => document.getElementById(id);
function time(value) {
  if (value == null) return '—';
  if (value < 1 && value > 0) return Math.round(value * 1000) + ' ms';
  return value >= 60 ? Math.floor(value / 60) + 'm ' + Math.round(value % 60) + 's' : Math.round(value * 10) / 10 + ' s';
}
async function update() {
  try {
    const response = await fetch('v1/status', {cache:'no-store', signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw Error();
    const s = await response.json(), last = s.lastDraft || {};
    for (const [id,value] of Object.entries({users:s.onlineUsers, waiting:s.waiting, slots:s.running+' / '+s.capacity,
      eta:s.nextWaitSeconds == null ? (s.capacity ? 'Estimating' : 'Offline') : time(s.nextWaitSeconds),
      'wait-time':time(last.waitSeconds), load:time(last.modelLoadSeconds), first:time(last.firstTextSeconds), duration:time(last.runSeconds)})) {
      byId(id).textContent = value;
    }
    const rows = s.workers.map(w => {
      const row = document.createElement('div'), name = document.createElement('strong'), info = document.createElement('span');
      row.className = 'worker'; name.textContent = w.name;
      info.textContent = !w.online ? 'Offline' : [w.busy?'Busy':'Available',w.warm?'Warm':'Loading', (w.vramBytes/2**30).toFixed(1)+' GiB in VRAM'].join(' · ');
      row.append(name,info); return row;
    });
    byId('workers').replaceChildren(...(rows.length?rows:['No GPUs connected.']));
    byId('updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
  } catch { byId('updated').textContent = 'Connection lost · retrying'; }
  setTimeout(update, 4000);
}
update();
