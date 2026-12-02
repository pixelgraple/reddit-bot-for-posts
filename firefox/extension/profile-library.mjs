import {
  FACETS, GROUPS, IMPORTED_FILE, LIBRARY_KEY, PROFILE_PAGE, SHEET_SCHEMA, activeReference, downloadSheet, emptyLibrary,
  choiceKey, enabledRows, exportSheet, fetchCatalog, installSheet, memoryNumbers, setActive, setChoices,
} from './personas.mjs';
import {normalizeReplyLength,REPLY_WORDS} from './core.mjs';
import {makeReplyLengthFields,readReplyLengthFields} from './reply-length-fields.mjs';

const byId = id => document.getElementById(id);
function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}
function button(text, action, className = '', key = '') {
  const el = node('button', className, text);
  el.type = 'button';
  if (key) el.dataset.key = key;
  el.addEventListener('click', action);
  return el;
}
function toggle(title, checked, action, key) {
  const el = node('input', 'pl-switch');
  el.type = 'checkbox';
  el.setAttribute('role', 'switch');
  el.setAttribute('aria-label', title);
  el.dataset.key = key;
  el.checked = checked;
  el.addEventListener('change', () => action(el.checked));
  return el;
}
function bookplate(profile) {
  const mark = node('span', 'pl-bookplate', profile.name.split(/\s+/).map(word => word[0]).slice(0,2).join(''));
  mark.dataset.tone = GROUPS.indexOf(profile.group);
  mark.setAttribute('aria-hidden', 'true');
  return mark;
}
function info(profile) {
  return profile.role + ' · age ' + profile.age;
}

export async function installProfileLibrary(store, onChange) {
  const home = byId('library-home'), detail = byId('library-detail'), list = byId('library-list');
  const feedback = byId('library-feedback'), search = byId('library-search'), group = byId('library-group');
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('myvoice-profile-library') : null;
  let library = emptyLibrary(), view = 'local', catalog = null, selected = null;
  let readVersion = 0, fetching = false, catalogError = '';
  const downloading = new Set(), openGroups = new Set(), openStories = new Set();
  const openAges=new Map(), memorySearch=new Map();
  let defaultRange=REPLY_WORDS;
  const pendingRanges=new Map();
  for (const name of GROUPS) group.add(new Option(name, name));

  function say(message, error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
  }
  function openDetail(id) {
    selected = id;
    openGroups.clear();
    openStories.clear();
    openAges.clear();
    memorySearch.clear();
    openStories.add('personality-0');
    if (library.items[id]?.sheet.schema<3) {
      openStories.add('childhood-0');
      openStories.add('adult-0');
    }
    openGroups.add('personality');
    openGroups.add('typing');
    say('');
    const focus=()=>{ if(selected===id) detail.querySelector('h2')?.focus(); };
    if (library.items[id]?.sheet.childhood) {
      ++readVersion;
      render();
      focus();
    } else refresh().then(focus).catch(error=>say(error.message,true));
  }
  function closeDetail() {
    const id = selected;
    selected = null;
    say('');
    render();
    list.querySelector('[data-key="edit-' + id + '"]')?.focus();
  }
  async function refresh() {
    const version = ++readVersion;
    const [saved,writing] = await Promise.all([store.getLibraryView ? store.getLibraryView(selected) : store.get(LIBRARY_KEY),store.get('writingSettings')]);
    if (version !== readVersion) return;
    library = saved ?? emptyLibrary();
    if (selected && !library.items[selected]) selected = null;
    defaultRange=normalizeReplyLength(writing?.replyLength,writing?.targetWords);
    onChange(activeReference(library),library.file,defaultRange);
    render();
  }
  async function publish() {
    channel?.postMessage('updated');
    await refresh();
  }
  async function commit(change, message, ids=selected ? [selected] : []) {
    try {
      await store.updateLibrary(change,ids);
      await publish();
      say(message);
    } catch (error) {
      await refresh();
      say(error.message, true);
    }
  }
  function useSwitch(profile) {
    const label = node('label', 'pl-use');
    label.append(toggle('Use ' + profile.name, library.active === profile.id,
      on => commit(state => setActive(state, profile.id, on),
        on ? profile.name + ' is active for new drafts.' : 'Personal mode is active.'),
      'use-' + profile.id), node('span', '', 'Use profile'));
    return label;
  }
  async function getSheet(item) {
    if (downloading.has(item.id)) return;
    downloading.add(item.id);
    render();
    try {
      const sheet = await downloadSheet(item);
      await commit(state => installSheet(state, sheet), sheet.name + ' was added to Downloaded.');
    } catch (error) {
      say('Could not download ' + item.name + '. ' + error.message, true);
    } finally {
      downloading.delete(item.id);
      render();
    }
  }
  async function selectView(next) {
    const changed = view !== next;
    view = next;
    selected = null;
    if (changed) { search.value = ''; group.value = ''; }
    say('');
    if (view !== 'github' || catalog || fetching) { render(); return; }
    fetching = true;
    catalogError = '';
    render();
    try {
      catalog = await fetchCatalog();
    } catch (error) {
      catalogError = 'Could not reach the GitHub catalog. ' + error.message;
    } finally {
      fetching = false;
      render();
    }
  }
  function card(profile) {
    const local = Object.hasOwn(library.items, profile.id);
    const el = node('article', 'pl-card');
    el.dataset.profile = profile.id;
    el.classList.toggle('is-active', library.active === profile.id);
    const heading = node('div', 'pl-card-heading'), id = node('div');
    id.append(node('h3', '', profile.name), node('p', 'pl-role', info(profile)));
    heading.append(bookplate(profile), id);
    const actions = node('div', 'pl-card-actions');
    if (local) {
      actions.append(useSwitch(profile), button('Customize', () => openDetail(profile.id), 'pl-link', 'edit-' + profile.id));
    } else {
      const pending = downloading.has(profile.id);
      const download = button(pending ? 'Downloading…' : 'Download', () => getSheet(profile), 'pl-action', 'get-' + profile.id);
      download.disabled = pending;
      actions.append(node('span', 'pl-category', profile.group), download);
    }
    el.append(heading, node('p', 'pl-summary', profile.summary), actions);
    return el;
  }
  function empty(title, explanation, action) {
    const el = node('div', 'pl-empty');
    const art = node('span', 'pl-empty-art');
    art.setAttribute('aria-hidden','true');
    art.append(node('i'),node('i'),node('i'));
    el.append(art, node('h2', '', title), node('p', '', explanation));
    if (action) el.append(action);
    return el;
  }
  function renderHome() {
    const current = byId('library-current'), active = activeReference(library);
    const desc = node('div');
    desc.append(node('span','pl-caption','ACTIVE REFERENCE'), node('strong', '', active?.sheet?.name ?? active?.file?.name ?? 'Personal mode'));
    current.replaceChildren(desc, active?.sheet
      ? button('Customize active profile', () => openDetail(active.sheet.id), 'pl-link', 'current-edit')
      : node('span', 'pl-current-note', active?.file ? 'Imported text file' : 'Your own notes and answers, when available.'));
    byId('library-local').setAttribute('aria-pressed', String(view === 'local'));
    byId('library-github').setAttribute('aria-pressed', String(view === 'github'));
    const source = view === 'github' ? catalog ?? [] : Object.values(library.items).map(item => item.sheet);
    byId('library-filters').hidden = !source.length;
    list.replaceChildren();
    if (!source.length) {
      if (view === 'local') list.append(empty('Your library is empty',
        'Browse the collection and download the people whose voices you want to try.',
        button('Browse GitHub profiles', () => selectView('github'), 'pl-primary')));
      else if (fetching) list.append(node('p','pl-pending','Loading the catalog from GitHub…'));
      else list.append(empty('Catalog unavailable', catalogError, button('Try again', () => selectView('github'), 'pl-primary')));
      return;
    }
    const query = search.value.trim().toLowerCase();
    const filtered = source.filter(p => (!group.value || p.group === group.value) &&
      (!query || [p.name, p.role, p.group, p.summary].join(' ').toLowerCase().includes(query)))
      .sort((a,b) => a.name.localeCompare(b.name));
    const bar = node('div', 'pl-results');
    bar.append(node('span','',filtered.length + (filtered.length === 1 ? ' profile' : ' profiles')));
    if (view === 'github') {
      const link = node('a', 'pl-link', 'View on GitHub ↗');
      link.href = PROFILE_PAGE;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      bar.append(link);
    }
    list.append(bar);
    const grid = node('div', 'pl-grid');
    if (filtered.length) grid.append(...filtered.map(card));
    else grid.append(node('p','pl-pending','No profiles match your search.'));
    list.append(grid);
  }
  function profileRangeEditor(entry) {
    const {id,name}=entry.sheet;
    const range=entry.replyLength??defaultRange;
    const wrapper=node('div','profile-reply-range');
    const fields=makeReplyLengthFields('profile',pendingRanges.get(id)??range);
    fields.addEventListener('input',()=>pendingRanges.set(id,{min:fields.elements.min.value,max:fields.elements.max.value}));
    const actions=node('div','profile-range-actions');
    const status=node('p','profile-range-status',entry.replyLength?
      'Saved for '+name+' · '+range.min+'–'+range.max+' words':'Using your browser default · '+range.min+'–'+range.max+' words');
    status.setAttribute('role','status');
    async function save(reset) {
      let next;
      try {
        if(!reset)next=readReplyLengthFields(fields);
        fields.disabled=true;
        for(const control of actions.children)control.disabled=true;
        await store.updateLibrary(state=>{
          const current=state.items[id];
          if(!current)throw Error('This profile is no longer in your library.');
          if(reset)delete current.replyLength;
          else current.replyLength=next;
        },[id]);
        pendingRanges.delete(id);
        await publish();
        say(reset?name+' now uses the browser default.':'Reply length saved for '+name+'.');
      } catch(error) {
        status.textContent=error.message;
      } finally {
        fields.disabled=false;
        for(const control of actions.children)control.disabled=false;
      }
    }
    actions.append(button('Save range',()=>save(false),'pl-action','profile-length-save'));
    if(entry.replyLength)actions.append(button('Use browser default',()=>save(true),'pl-link','profile-length-reset'));
    wrapper.append(fields,actions,status);
    return wrapper;
  }
  function addChoice(body,entry,key,i,off,name) {
    const row=entry.sheet[key][i], title=FACETS[key], id=entry.sheet.id;
    const label = node('label','pl-choice'), copy = node('span');
    copy.append(node('strong','',name), node('span','',row.summary ?? row.text));
    if (row.example) copy.append(node('q','',row.example));
    const check = toggle(row.label ?? name + '. ' + (row.summary ?? row.text), !off.has(choiceKey(entry.sheet,key,i)),
      on => commit(state => setChoices(state,id,key,[row.id??i],on), title + ' updated.'), key + '-' + i);
    label.append(copy, check);
    body.append(label);
    if (row.summary) {
      const reader = node('details','pl-reading'), storyKey = key+'-'+i;
      reader.dataset.story = storyKey;
      reader.open = openStories.has(storyKey);
      const description = key === 'personality' ? 'Personality portrait' : key === 'life' ? 'Life and emotions' : 'Full memory';
      const caption = node('summary');
      caption.dataset.key = 'read-'+storyKey;
      caption.append(node('span','',description), node('small','',row.text.split(/\s+/u).length+' words'));
      reader.append(caption);
      function showText() {
        if (!reader.open || reader.querySelector('.pl-story-text')) return;
        const pages = node('div','pl-story-text');
        for (const paragraph of row.text.split(/\n\s*\n/)) pages.append(node('p','',paragraph));
        reader.append(pages);
      }
      showText();
      reader.addEventListener('toggle',()=>{
        if (!reader.isConnected) return;
        if (reader.open) openStories.add(storyKey); else openStories.delete(storyKey);
        showText();
      });
      body.append(reader);
    }
  }
  function memoryBrowser(entry,key,off) {
    const wrapper=node('div','pl-memory-browser'), field=node('input','pl-memory-search'), groups=node('div');
    field.type='search';
    field.placeholder='Search these memories';
    field.setAttribute('aria-label','Search '+FACETS[key].toLowerCase());
    field.dataset.key=key+'-search';
    field.value=memorySearch.get(key)??'';
    const ages=new Map(), numbers=memoryNumbers(entry.sheet,key);
    entry.sheet[key].forEach((row,index)=>{
      if (!ages.has(row.age)) ages.set(row.age,[]);
      ages.get(row.age).push(index);
    });
    for (const indices of ages.values()) indices.sort((a,b)=>numbers.get(entry.sheet[key][a])-numbers.get(entry.sheet[key][b]));
    const ordered=[...ages].sort(([a],[b])=>a-b);
    function show() {
      const term=field.value.trim().toLowerCase();
      const fragment=document.createDocumentFragment();
      for (const [age,indices] of ordered) {
        const ageKey=key+'-age-'+age, ageTitle='Age '+age;
        const visible=term ? indices.filter(i=>{
          const row=entry.sheet[key][i];
          return ageTitle.toLowerCase().includes(term) || row.summary.toLowerCase().includes(term) || row.text.toLowerCase().includes(term);
        }) : indices;
        if (!visible.length) continue;
        const ageBox=node('details','pl-memory-age'), heading=node('summary');
        const total=indices.filter(i=>!off.has(choiceKey(entry.sheet,key,i))).length;
        heading.dataset.key=ageKey;
        heading.append(node('strong','',ageTitle),node('span','pl-age-count',term ? visible.length+' matching' : total+' of '+indices.length+' enabled'));
        ageBox.dataset.age=String(age);
        ageBox.open=Boolean(term) || (openAges.get(ageKey)??age===ordered[0][0]);
        ageBox.append(heading);
        function fill() {
          if (!ageBox.open || ageBox.children.length>1) return;
          const choices=node('div','pl-age-choices');
          for (const i of visible) addChoice(choices,entry,key,i,off,ageTitle+' · Memory '+numbers.get(entry.sheet[key][i]));
          ageBox.append(choices);
        }
        fill();
        ageBox.addEventListener('toggle',()=>{
          if (!ageBox.isConnected) return;
          if (!term) openAges.set(ageKey,ageBox.open);
          fill();
        });
        fragment.append(ageBox);
      }
      if (!fragment.childElementCount) fragment.append(node('p','pl-pending','No memories match your search.'));
      groups.replaceChildren(fragment);
    }
    field.addEventListener('input',()=>{memorySearch.set(key,field.value);show();});
    wrapper.append(field,groups);
    show();
    return wrapper;
  }
  function groupEditor(entry, key, title) {
    const rows = entry.sheet[key], off=new Set(entry.off), enabled = enabledRows(entry,key).length;
    const id = entry.sheet.id, box = node('details','pl-group');
    box.dataset.facet = key;
    box.open = openGroups.has(key);
    const summary = node('summary');
    summary.dataset.key = 'group-' + key;
    summary.append(node('strong','',title), node('span','pl-count',enabled + ' of ' + rows.length), node('span','pl-caret','⌄'));
    summary.lastChild.setAttribute('aria-hidden','true');
    box.append(summary);
    const body = node('div', 'pl-group-body'), tools = node('div','pl-group-tools');
    for (const [on, name] of [[true,'Use all'],[false,'Use none']]) {
      const control = button(name, () => commit(state => setChoices(state,id,key,state.items[id].sheet[key].keys(),on), title + ' updated.'),
        'pl-link', key + (on ? '-all' : '-none'));
      control.disabled = on ? enabled === rows.length : enabled === 0;
      tools.append(control);
    }
    if(key==='personality')body.append(profileRangeEditor(entry));
    body.append(tools);
    if (entry.sheet.schema>=3 && (key==='childhood' || key==='adult')) body.append(memoryBrowser(entry,key,off));
    else rows.forEach((row,i)=>addChoice(body,entry,key,i,off,row.label??'Age '+row.age));
    box.append(body);
    return box;
  }
  function saveExport(entry) {
    const url = URL.createObjectURL(new Blob([exportSheet(entry)], {type:'text/markdown;charset=utf-8'}));
    const link = node('a');
    link.href = url;
    link.download = entry.sheet.id + '-reference.md';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function renderDetail(entry) {
    const p = entry.sheet, hero = node('div', 'pl-detail-hero'), name = node('div','pl-detail-name');
    const heading = node('h2','',p.name);
    heading.tabIndex = -1;
    name.append(node('span','pl-caption',p.group), heading, node('p','pl-role',info(p)));
    hero.append(bookplate(p), name);
    const intro = node('div', 'pl-intro'), actions = node('div','pl-detail-actions');
    actions.append(useSwitch(p), button('Export sheet', () => saveExport(entry), 'pl-action', 'export'));
    intro.append(hero, node('p','pl-detail-summary',p.summary), actions);
    detail.replaceChildren(button('← Back to library',closeDetail,'pl-back','back'), intro,
      node('p','pl-detail-hint','Choose what this fictional profile can use. Changes are saved in this browser.'),
      ...Object.entries(FACETS).map(([key,title]) => groupEditor(entry,key,title)));
    if (p.schema < SHEET_SCHEMA) {
      const upgrade = button('Update profile memories', async () => {
        upgrade.disabled = true;
        try {
          const reply = await browser.runtime.sendMessage({type:'profiles:refresh'});
          if (!reply?.ok) throw Error(reply?.error || 'Could not update this profile.');
          await refresh();
        } catch (error) { say(error.message,true); }
        finally { upgrade.disabled = false; }
      }, 'pl-action', 'update-memories');
      actions.append(upgrade);
    }
  }
  let displayed = null;
  function render() {
    const panel = byId('panel-personas');
    const focus = panel.contains(document.activeElement) ? document.activeElement.dataset.key : '';
    if (selected && displayed === selected) {
      for (const box of detail.querySelectorAll('details[data-facet]')) {
        if (box.open) openGroups.add(box.dataset.facet); else openGroups.delete(box.dataset.facet);
      }
      for (const reader of detail.querySelectorAll('details[data-story]')) {
        if (reader.open) openStories.add(reader.dataset.story); else openStories.delete(reader.dataset.story);
      }
    }
    const showDetail=Boolean(selected && library.items[selected]?.sheet.childhood);
    home.hidden = showDetail;
    detail.hidden = !showDetail;
    if (showDetail) renderDetail(library.items[selected]); else renderHome();
    displayed = selected;
    if (focus) (selected ? detail : home).querySelector('[data-key="' + focus + '"]')?.focus({preventScroll:true});
  }
  byId('library-local').addEventListener('click', () => selectView('local'));
  byId('library-github').addEventListener('click', () => selectView('github'));
  search.addEventListener('input', render);
  group.addEventListener('change', render);
  channel?.addEventListener('message', () => refresh().catch(e => say(e.message,true)));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh().catch(e => say(e.message,true));
  });
  await refresh();
  return {publish,openPersonality() {
    if(!library.items[library.active])return;
    openDetail(library.active);
    const min=byId('profile-length-min');
    min.closest('details').open=true;
    min.scrollIntoView({block:'center'});
    min.focus({preventScroll:true});
  }, async selectFile(useFile) {
    await store.updateLibrary(state => {
      if (useFile && !state.file) throw Error('Import a reference file first.');
      state.active = useFile ? IMPORTED_FILE : null;
    },[]);
    await publish();
  }};
}
