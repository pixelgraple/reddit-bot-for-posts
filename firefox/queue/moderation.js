const el = id => document.getElementById(id);
const formatDate = new Intl.DateTimeFormat(undefined, {dateStyle:'medium', timeStyle:'short'});
const subjectLabel = (kind, label) => kind === 'browser' ? 'Browser ' + label : 'u/' + label;

export function setupModeration(post, refresh, onSessionEnd) {
  const dialog = el('ban-dialog');
  const reason = el('ban-reason');
  const input = el('ban-name');
  let page = 1, epoch = 0, selection, saving = false, reasons = {};

  function clear() {
    epoch++;
    page = 1; reasons = {}; selection = null; saving = false;
    if (dialog.open) dialog.close();
    el('ban-form').reset();
    el('ban-confirm').disabled = false;
    el('ban-cancel').disabled = false;
    el('bans').replaceChildren();
    reason.replaceChildren();
    for (const key of ['ban-count','ban-page','ban-feedback','ban-empty','ban-title','ban-description','ban-error']) el(key).textContent = '';
    el('ban-pager').hidden = true;
  }

  function open({kind, target, label, id}) {
    const revoke = Boolean(id), enterName = !target && !id;
    selection = {kind, target, label, id};
    input.value = '';
    input.required = enterName;
    input.disabled = !enterName;
    el('ban-name-field').hidden = !enterName;
    el('ban-title').textContent = revoke ? 'Lift this ban?' : enterName ? 'Ban a Reddit account' : 'Ban ' + label + '?';
    el('ban-description').textContent = revoke
      ? 'Remove the shared GPU ban for ' + label + '.'
      : 'This stops matching drafts and reference indexing, including requests already in the queue.';
    reason.replaceChildren(new Option('Choose a reason', ''), ...Object.entries(reasons).map(([key, name]) => new Option(name, key)));
    reason.disabled = revoke;
    el('ban-reason-field').hidden = revoke;
    el('ban-guidance').hidden = revoke;
    el('ban-confirm').textContent = revoke ? 'Lift ban' : 'Ban ' + (kind === 'reddit' ? 'account' : 'browser');
    el('ban-confirm').classList.toggle('restrict-btn', !revoke);
    el('ban-error').textContent = '';
    dialog.showModal();
    (enterName ? input : revoke ? el('ban-cancel') : reason).focus();
  }

  function action(text, details) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'access-action';
    button.textContent = text;
    button.setAttribute('aria-label', text + ' · ' + details.label);
    button.addEventListener('click', () => open(details));
    return button;
  }

  function personAction(person, label) {
    const kind = person.redditUsername ? 'reddit' : 'browser';
    const group = document.createElement('div');
    group.className = 'person-action';
    group.append(action(person.banId ? 'Lift ban' : kind === 'reddit' ? 'Ban account' : 'Ban browser',
      {kind, target:person.banTarget, label, id:person.banId}));
    return group;
  }

  function paint(data) {
    page = data.page; reasons = data.reasons;
    el('ban-count').textContent = '(' + data.total.toLocaleString() + ')';
    el('ban-empty').textContent = data.total ? '' : 'No active bans.';
    const rows = document.createDocumentFragment();
    for (const ban of data.bans) {
      const row = document.createElement('li'), details = document.createElement('div');
      const name = document.createElement('strong'), meta = document.createElement('span');
      const label = subjectLabel(ban.kind, ban.label);
      name.textContent = label;
      meta.textContent = (reasons[ban.reason] || ban.reason) + ' · ' + formatDate.format(ban.created * 1000);
      details.append(name, meta);
      row.append(details, action('Lift ban', {kind:ban.kind, label, id:ban.id}));
      rows.append(row);
    }
    el('bans').replaceChildren(rows);
    el('ban-pager').hidden = data.pages <= 1;
    el('ban-page').textContent = 'Page ' + page + ' of ' + data.pages;
    el('ban-prev').disabled = page <= 1;
    el('ban-next').disabled = page >= data.pages;
  }

  el('ban-account').addEventListener('click', () => open({kind:'reddit'}));
  el('ban-prev').addEventListener('click', () => {page--; refresh();});
  el('ban-next').addEventListener('click', () => {page++; refresh();});
  el('ban-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {if (saving) event.preventDefault();});
  el('ban-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !selection) return;
    const {kind, label, id} = selection;
    const target = selection.target || input.value.trim();
    const serial = epoch;
    saving = true;
    el('ban-error').textContent = '';
    el('ban-confirm').disabled = el('ban-cancel').disabled = true;
    try {
      const result = id ? await post('api/bans/revoke', {id}) : await post('api/bans', {kind, target, reason:reason.value});
      if (serial !== epoch) return;
      dialog.close();
      const display = label || subjectLabel(kind, target.replace(/^\/?u\//i,'').toLowerCase());
      el('ban-feedback').textContent = id
        ? display + (result.removed ? ' · Ban lifted.' : ' · This ban was already lifted.')
        : display + ' · Ban in effect.';
      if (!id) page = 1;
      await refresh();
    } catch (err) {
      if (serial !== epoch) return;
      if (err.status === 401) onSessionEnd();
      else el('ban-error').textContent = err.status ? err.message : 'Could not confirm the change. Refresh the list to check its status.';
    } finally {
      if (serial === epoch) {
        saving = false;
        el('ban-confirm').disabled = el('ban-cancel').disabled = false;
      }
    }
  });
  return {clear, paint, personAction, get page() {return page;}};
}
