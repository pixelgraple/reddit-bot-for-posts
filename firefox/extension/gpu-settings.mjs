import {desktop} from './gpu-client.mjs';
import {selectedRoute,selectPublic,selectLocalOllama,awaitDesktopSelection,publicStatus,queueDuration,usageAccount,shareUsageAccount} from './public-queue.mjs';
import {CHAT_MODEL,EMBED_MODEL,localModels} from './ollama.mjs';

export function installGpuControls() {
  const el = id => document.getElementById(id);
  const dialog = el('gpu-dialog'), trigger = el('service-status');
  const manager = el('gpu-pool-owner'), manageButton = el('gpu-manage');
  let state, health = {}, refreshing = false, polling = false, requesting = false;
  let section = '', timer, lastJob = '', revision = 0;
  let route = 'auto', pool = null, publicError = '', inspectingPool = false, publicRefreshing = false;
  let helper = true;
  const empty = {mode:'local',address:'',gpu:'',owner:false,poolOwner:false,devices:[],job:{state:'idle',message:''}};
  const busy = () => requesting || state?.job.state === 'running';

  function feedback(message, error = false) {
    const area = el('gpu-feedback');
    area.textContent = message;
    area.hidden = !message;
    area.classList.toggle('warning', error);
  }
  function form(name, focus = false) {
    section = name;
    el('gpu-connect').hidden = name !== 'cloud';
    el('gpu-local-setup').hidden = name !== 'local';
    if (focus && name === 'cloud') el('gpu-ssh').focus();
    if (focus && name === 'local') el('gpu-local-setup').querySelector('button').focus();
  }
  function draw() {
    if (!state) return;
    const publicMode = route === 'public';
    const direct = route === 'loopback' || (route === 'auto' && !helper);
    const running = busy(), mode = direct ? 'local' : state.mode, selected = direct ? health.direct : health[mode];
    const label = mode === 'cloud' ? 'My rental' : 'Local GPU';
    trigger.textContent = publicMode ? ('Public queue' + (pool?.capacity ? ' ready' : ' · offline') + ' ▾') :
      (helper || selected?.ready ? label + (selected?.ready ? ' ready' : selected ? ' · setup' : '') : 'GPU settings') + ' ▾';
    trigger.classList.toggle('error', publicMode ? !pool?.capacity : helper && !!selected && !selected.ready);
    el('gpu-public-card').classList.toggle('gpu-selected',publicMode);
    el('gpu-public-state').textContent = !pool ? (publicError ? 'Queue service unavailable' : 'Checking shared GPUs…') : pool.capacity ?
      pool.capacity + (pool.capacity === 1 ? ' online GPU' : ' online GPUs') : 'All public GPUs offline';
    el('gpu-public').textContent = publicMode ? 'In use' : 'Use public queue';
    el('gpu-public').disabled = publicMode || !pool?.capacity || running;
    el('pool-users').textContent = pool?.onlineUsers ?? '—';
    el('pool-waiting').textContent = pool?.waiting ?? '—';
    el('pool-slots').textContent = pool ? pool.running + ' / ' + pool.capacity : '—';
    el('pool-eta').textContent = pool?.capacity ? queueDuration(pool.nextWaitSeconds) : '—';
    const last = pool?.lastDraft;
    el('pool-timings').textContent = last ? 'Last draft · model load ' + (last.modelLoadSeconds == null ? 'unavailable' : queueDuration(last.modelLoadSeconds)) +
      ' · first words ' + queueDuration(last.firstTextSeconds) + ' · generation ' + queueDuration(last.runSeconds) :
      pool ? 'Waiting for the first completed public draft.' : publicError || 'Connecting to the public queue…';
    el('gpu-helper-note').hidden = helper;
    el('gpu-sharing').hidden = !helper;
    manager.hidden = manageButton.hidden = !state.poolOwner;
    for (const choice of ['local', 'cloud']) {
      const localOllama = choice === 'local' && (!helper || direct);
      const live = localOllama ? health.direct : health[choice];
      const current = !publicMode && mode === choice && (helper || direct) && live?.ready;
      const button = el('gpu-' + choice), card = el('gpu-' + choice + '-card');
      card.classList.toggle('gpu-selected', !!current);
      const liveLabel = live?.ready && choice === 'cloud' ?
        [state.gpu, live.warm ? `Warm · ${(live.vramBytes / 2 ** 30).toFixed(1)} GiB in VRAM` : 'Loading into VRAM'].filter(Boolean).join(' · ') :
        live?.detail || 'Checking…';
      el('gpu-' + choice + '-state').textContent = helper || localOllama ? liveLabel : 'Ubuntu desktop helper required';
      button.textContent = current ? 'In use' : live?.ready ? 'Use ' + choice + ' GPU' :
        choice === 'local' ? (helper ? 'Set up local GPU' : 'Use local Ollama') : state.address ? 'Reconnect rental' : 'Connect a rental';
      button.disabled = (!helper && !(localOllama && live?.ready)) || running || current;
    }
    el('gpu-change').hidden = !state.address;
    el('gpu-change').disabled = running;
    el('gpu-owner').hidden = !state.owner;
    el('gpu-share-address').value = state.address;
    const list = el('gpu-devices');
    if (list.dataset.signature !== JSON.stringify(state.devices)) {
      list.replaceChildren();
      for (const device of state.devices) {
        const row = document.createElement('div'), name = document.createElement('span'), remove = document.createElement('button');
        name.textContent = device.name;
        remove.type = 'button';
        remove.textContent = 'Remove access';
        remove.addEventListener('click', () => run('unpair', {id: device.id}));
        row.className = 'gpu-peer';
        row.append(name, remove);
        list.append(row);
      }
      list.dataset.signature = JSON.stringify(state.devices);
    }
    dialog.querySelectorAll('button[type="submit"], #gpu-devices button, #gpu-pool-workers button').forEach(b => b.disabled = running);
    const job = state.job;
    el('gpu-job').hidden = !job.message;
    el('gpu-job').classList.toggle('warning', job.state === 'error');
    el('gpu-job-text').textContent = job.message;
    const bar = el('gpu-progress'), percent = job.message.match(/(\d+)%/);
    bar.hidden = job.state !== 'running';
    if (percent) { bar.max = 100; bar.value = Number(percent[1]); }
    else bar.removeAttribute('value');
  }
  async function view() {
    try { state = await desktop('view'); helper = true; }
    catch { state = empty; helper = false; }
    draw();
    return state;
  }
  async function refreshPublic() {
    if (publicRefreshing) return;
    publicRefreshing = true;
    try { route = await selectedRoute(); pool = await publicStatus(route === 'public'); publicError = ''; }
    catch (error) { pool = null; publicError = error.message || 'Live queue data unavailable.'; }
    finally { publicRefreshing = false; draw(); }
  }
  async function adminList() {
    if (!state?.poolOwner || !manager.open || inspectingPool) return;
    inspectingPool = true;
    try {
      const {workers} = await desktop('poolAdmin'), list = el('gpu-pool-workers');
      list.replaceChildren();
      if (!workers.length) list.textContent = 'No public GPUs connected yet.';
      for (const w of workers) {
        const row = document.createElement('div'), label = document.createElement('span'), button = document.createElement('button');
        row.className = 'gpu-peer'; label.textContent = w.name + (w.online ? ' · online' : ' · offline');
        button.type = 'button'; button.textContent = 'Remove slot';
        button.disabled = busy();
        button.addEventListener('click', () => run('poolRemove', {id:w.id}));
        row.append(label,button); list.append(row);
      }
    } catch (error) { feedback(error.message,true); }
    finally { inspectingPool = false; }
  }
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    const stamp = revision;
    try {
      await Promise.all([view(),refreshPublic()]);
      const observed = helper ? await desktop('probe') : {};
      if (!helper || route === 'loopback') {
        try {
          const names = (await localModels()).map(model => model.name.replace(/:latest$/, ''));
          const model = (el('model').value || CHAT_MODEL).replace(/:latest$/, '');
          const ready = names.includes(model) && names.includes(EMBED_MODEL);
          observed.direct = {ready, detail:ready ? 'Local Ollama is ready' : 'Install the writing and reference models in Ollama'};
        } catch { observed.direct = {ready:false, detail:'Local Ollama is unavailable'}; }
      }
      if (stamp === revision) health = observed;
      draw();
    } catch (error) {
      trigger.textContent = 'GPU setup ▾';
      feedback(error.message, true);
    } finally { refreshing = false; }
  }
  async function poll() {
    if (polling) return;
    polling = true;
    try {
      await view();
      if (lastJob === 'running' && state.job.state !== 'running') {
        route = await selectedRoute(state);
        revision++;
        await Promise.all([refresh(),adminList()]);
      }
      lastJob = state.job.state;
    } catch (error) { feedback(error.message, true); }
    finally { polling = false; }
  }
  async function run(op, fields = {}) {
    if (busy()) return;
    requesting = true;
    revision++;
    feedback('');
    draw();
    try {
      state = await desktop(op, fields);
      if (['connect','select','installLocal'].includes(op)) await awaitDesktopSelection(fields.mode || (op === 'installLocal' ? 'local' : 'cloud'));
      lastJob = 'running';
      form('');
      if (op === 'pair') { el('gpu-peer-key').value = ''; el('gpu-peer-name').value = ''; }
    } catch (error) { feedback(error.message, true); }
    finally { requesting = false; draw(); }
  }
  async function copy(value, fallback) {
    try { await navigator.clipboard.writeText(value); feedback('Copied to clipboard.'); }
    catch {
      fallback.hidden = false;
      fallback.value = value;
      fallback.select();
      feedback('Press Ctrl+C to copy the selected text.');
    }
  }
  el('gpu-public').addEventListener('click', async () => {
    try {
      await selectPublic(true); route = 'public'; form(''); feedback('Public queue selected.'); draw(); await refreshPublic();
    } catch (error) { feedback(error.message,true); }
  });
  manager.addEventListener('toggle', adminList);
  const share = el('pool-share-account'), accountHint = el('pool-share-hint');
  async function showUsageAccount() {
    const account = await usageAccount();
    share.checked = Boolean(account);
    accountHint.textContent = account ? 'Shared requests may include u/'+account+' while that account is signed in. Only the queue owner sees the name.' :
      'Optional. Shared GPU requests omit your Reddit username by default. Usage is free.';
  }
  share.addEventListener('change',async () => {
    share.disabled = true;
    try { await shareUsageAccount(share.checked); }
    catch (error) { feedback(error.message,true); }
    finally { await showUsageAccount(); share.disabled = false; }
  });
  let before = null, logRevision = 0;
  const log = el('gpu-usage-log'), older = el('gpu-usage-older'), logRows = el('gpu-usage-rows');
  async function showUsage(append=false) {
    if (!log.open || !state?.poolOwner) return;
    const serial=++logRevision;
    const status=el('gpu-usage-status');
    older.disabled=true; status.textContent='Loading usage…';
    try {
      const page=await desktop('poolUsage',append && before ? {before} : {});
      if (serial!==logRevision || !log.open) return;
      if (!append) logRows.replaceChildren();
      for (const op of page.operations) {
        const row=document.createElement('div'), title=document.createElement('strong'), details=document.createElement('p');
        title.textContent=(op.kind==='chat'?'Draft generation':'Reference indexing')+' · '+op.state;
        const who=op.redditUsername?'u/'+op.redditUsername:'No username';
        details.textContent=[new Date(op.queued*1000).toLocaleString(),who,(op.inputTokens??'—')+' in / '+(op.outputTokens??'—')+' out'].join(' · ');
        row.append(title,details); logRows.append(row);
      }
      before=page.nextBefore;
      older.hidden=!before;
      status.textContent=logRows.childElementCount?logRows.childElementCount+' operations shown.':'No shared GPU operations recorded yet.';
    } catch(error) { if(serial===logRevision) status.textContent=error.message; }
    finally { if(serial===logRevision) older.disabled=false; }
  }
  log.addEventListener('toggle',()=>{if(log.open) showUsage(); else { logRevision++; logRows.replaceChildren(); }});
  el('gpu-usage-refresh').addEventListener('click',()=>showUsage());
  older.addEventListener('click',()=>showUsage(true));
  el('gpu-pool-add').addEventListener('submit', e => {
    e.preventDefault();
    run('poolAdd',{command:el('gpu-pool-command').value.trim(),name:el('gpu-pool-name').value.trim()});
  });
  function openSettings(manage) {
    showUsageAccount().catch(error=>feedback(error.message,true));
    dialog.showModal();
    form('');
    manager.open = manage;
    dialog.scrollTop = 0;
    if (manage) {
      el('gpu-pool-command').focus({preventScroll:true});
      adminList();
    }
    refresh();
    let ticks = 0;
    timer = setInterval(() => {
      if (busy() || lastJob === 'running') poll();
      if (++ticks % 4 === 0) refreshPublic();
      if (ticks % 16 === 0 && manager.open) adminList();
    }, 900);
  }
  trigger.addEventListener('click', () => openSettings(false));
  manageButton.addEventListener('click', () => openSettings(true));
  dialog.addEventListener('close', () => clearInterval(timer));
  el('gpu-close').addEventListener('click', () => dialog.close());
  el('gpu-refresh').addEventListener('click', refresh);
  el('gpu-change').addEventListener('click', () => form('cloud', true));
  for (const choice of ['local', 'cloud']) {
    el('gpu-' + choice).addEventListener('click', async () => {
      if (choice === 'local' && !helper && health.direct?.ready) {
        try {
          await selectLocalOllama(); route = 'loopback'; form(''); feedback('Local Ollama selected.'); draw();
        } catch (error) { feedback(error.message,true); }
        return;
      }
      if (health[choice]?.ready) run('select', {mode: choice});
      else {
        if (choice === 'cloud' && state?.address && !el('gpu-ssh').value) el('gpu-ssh').value = state.address;
        form(choice, true);
      }
    });
  }
  for (const button of dialog.querySelectorAll('[data-gpu-cancel]')) button.addEventListener('click', () => form(''));
  el('gpu-connect').addEventListener('submit', e => { e.preventDefault(); run('connect', {command: el('gpu-ssh').value.trim()}); });
  el('gpu-local-setup').addEventListener('submit', e => { e.preventDefault(); run('installLocal'); });
  el('gpu-pair').addEventListener('submit', e => {
    e.preventDefault();
    run('pair', {key: el('gpu-peer-key').value.trim(), name: el('gpu-peer-name').value.trim()});
  });
  el('gpu-device-key').addEventListener('click', async () => {
    try { const result = await desktop('deviceKey'); await copy(result.key, el('gpu-key-output')); }
    catch (error) { feedback(error.message, true); }
  });
  el('gpu-copy-address').addEventListener('click', () => copy(state.address, el('gpu-share-address')));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => {
    if (document.hidden) return;
    if (busy() || lastJob === 'running') poll();
    else refresh();
  }, 15000);
  refresh();
}
