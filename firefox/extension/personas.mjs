export const LIBRARY_KEY = 'fictionalProfileLibrary';
export const PROFILE_SOURCE = 'https://raw.githubusercontent.com/pixelgraple/reddit-bot-for-posts/v2.6.0/profiles/';
export const PROFILE_PAGE = 'https://github.com/pixelgraple/reddit-bot-for-posts/tree/v2.6.0/profiles';
export const SHEET_SCHEMA = 2;
export const GROUPS = ['Care & community','Hands-on work','Games & culture','Everyday life'];
export const FACETS = {
  personality:'Personality', typing:'Typing style', typos:'Typo habits', life:'Life & emotions',
  childhood:'Childhood memories', adult:'Adult memories',
};
const sizes = {personality:2,typing:2,typos:2,life:3,childhood:12,adult:12};
const isMemory = key => key === 'childhood' || key === 'adult';
const string = (s, max) => typeof s === 'string' && s.trim().length > 0 && s.length <= max;
const slug = s => string(s,64) && /^[a-z]+(?:-[a-z]+)+$/.test(s);
function checkHeader(p) {
  if (!p || !slug(p.id) || !string(p.name,70) || !string(p.role,80) || !GROUPS.includes(p.group) ||
      !Number.isInteger(p.age) || p.age < 18 || p.age > 100 || !string(p.summary,320)) throw Error('Invalid profile description.');
}
export function validateSheet(p) {
  checkHeader(p);
  if (![1,SHEET_SCHEMA].includes(p.schema) || p.fictional !== true) throw Error('Unsupported reference sheet.');
  const seen = new Set();
  for (const [group,count] of Object.entries(sizes)) {
    if (!Array.isArray(p[group]) || p[group].length !== count) throw Error('Incomplete profile section: ' + FACETS[group]);
    for (const row of p[group]) {
      const expanded = p.schema === SHEET_SCHEMA && (isMemory(group) || group === 'personality' || group === 'life');
      if (!row || !string(row.text,expanded ? 7200 : 600) || seen.has(row.text)) throw Error('Missing or duplicate profile entry.');
      if (expanded && !string(row.summary,600)) throw Error('Missing entry summary.');
      if (expanded && group === 'personality' && !string(row.voice,450)) throw Error('Missing personality guidance.');
      if (row.example !== undefined && (group !== 'typing' || !string(row.example,240))) throw Error('Invalid writing example.');
      seen.add(row.text);
      if (isMemory(group)) {
        const [low,high] = group === 'childhood' ? [4,12] : [18,p.age];
        if (!Number.isInteger(row.age) || row.age < low || row.age > high) throw Error('Invalid memory age.');
      } else if (!string(row.label,90)) throw Error('Missing profile choice label.');
    }
  }
  return p;
}
async function fetchBytes(file, limit) {
  const response = await fetch(PROFILE_SOURCE + file, {credentials:'omit',redirect:'error',
    referrerPolicy:'no-referrer',signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw Error('GitHub returned HTTP ' + response.status + '. Try again in a moment.');
  if (Number(response.headers.get('content-length')) > limit) throw Error('The GitHub file exceeds the size limit.');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > limit) throw Error('The GitHub file exceeds the size limit.');
  return bytes;
}
export async function fetchCatalog() {
  const data = JSON.parse(new TextDecoder().decode(await fetchBytes('catalog.json', 100000)));
  if (data.schema !== SHEET_SCHEMA || !Array.isArray(data.profiles) || !data.profiles.length || data.profiles.length > 200) throw Error('Invalid GitHub catalog.');
  const ids = new Set();
  for (const item of data.profiles) {
    checkHeader(item);
    if (ids.has(item.id) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw Error('Invalid GitHub catalog entry.');
    ids.add(item.id);
  }
  return data.profiles;
}
export async function downloadSheet(item) {
  checkHeader(item);
  const data = await fetchBytes(item.id + '.json', 256 * 1024);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)), n=>n.toString(16).padStart(2,'0')).join('');
  if (hash !== item.sha256) throw Error('The downloaded sheet does not match the catalog. Please retry.');
  const sheet = validateSheet(JSON.parse(new TextDecoder().decode(data)));
  if (sheet.schema !== SHEET_SCHEMA) throw Error('The downloaded sheet is from an older collection.');
  if (['id','name','age','role','group','summary'].some(key=>sheet[key]!==item[key])) throw Error('The downloaded profile differs from its listing.');
  return sheet;
}
export const IMPORTED_FILE = '@file';
export const emptyLibrary = () => ({active:null,items:{},file:null});
export const activeEntry = library => library?.items?.[library.active] || null;
export async function refreshInstalledSheets(store, onChange = () => {}) {
  const saved = await store.get(LIBRARY_KEY);
  const stale = new Set(Object.values(saved?.items ?? {}).filter(entry => entry.sheet.schema < SHEET_SCHEMA).map(entry => entry.sheet.id));
  if (!stale.size) return false;
  const catalog = await fetchCatalog();
  let changed = false, failure;
  for (const item of catalog.filter(item => stale.has(item.id))) {
    try {
      const sheet = await downloadSheet(item);
      const updated = await store.updateLibrary(library => {
        const entry = library.items[item.id];
        if (!entry || entry.sheet.schema >= sheet.schema) return false;
        // The published choices keep their order and meaning between these versions.
        // Replace only the content, inside the transaction with the latest switches.
        entry.sheet = sheet;
        return true;
      });
      if (updated) { changed = true; onChange(); }
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
  return changed;
}
export function activeReference(library) {
  return library?.active === IMPORTED_FILE && library.file ? {file:library.file} : activeEntry(library);
}
export function referenceIdentity(source) {
  if (source?.file) return 'file:' + source.file.hash;
  if(!source?.sheet)return 'personal';
  const choices=[source.sheet.id,source.sheet.schema,[...source.off].sort()];
  if(source.replyLength)choices.push(source.replyLength);
  return JSON.stringify(choices);
}
export function installSheet(library,sheet) {
  validateSheet(sheet);
  if (!Object.hasOwn(library.items,sheet.id)) library.items[sheet.id] = {sheet,off:['typos:1']};
}
export function setActive(library,id,on) {
  if (!Object.hasOwn(library.items,id)) throw Error('Download this profile first.');
  if (on) library.active = id;
  else if (library.active === id) library.active = null;
}
export function setChoices(library,id,group,indices,on) {
  const entry=library.items[id];
  if (!entry || !Object.hasOwn(sizes,group)) throw Error('Unknown profile section.');
  const off=new Set(entry.off);
  for (const i of indices) {
    if (!Number.isInteger(i) || i<0 || i>=entry.sheet[group].length) throw Error('Unknown profile choice.');
    const key=group+':'+i;
    if (on) off.delete(key); else off.add(key);
  }
  entry.off=[...off];
}
export function enabledRows(entry,group) {
  return entry.sheet[group].filter((_,i)=>!entry.off.includes(group+':'+i));
}
export function personaMaterial(entry) {
  const voice=['personality','typing','typos'].flatMap(key=>enabledRows(entry,key).map(row=>row.voice ?? row.text));
  const portraits=enabledRows(entry,'personality').filter(row=>row.voice).map(({label,text})=>({label,text}));
  const examples=enabledRows(entry,'typing').map(row=>row.example).filter(Boolean);
  const sections=['life','childhood','adult'].flatMap(key=>enabledRows(entry,key).map(row=>({
    heading:isMemory(key) ? (key==='childhood'?'Childhood':'Adulthood')+' · age '+row.age : row.label,
    summary:row.summary ?? row.text, text:row.text, period:key, age:row.age
  }))).map((row,id)=>({...row,id}));
  return {voice,portraits,examples,sections,hasTypos:enabledRows(entry,'typos').length>0};
}
export function exportSheet(entry) {
  const p=entry.sheet;
  const lines=['# '+p.name,'',p.role+' · age '+p.age+' · fictional character',''];
  for (const [key,title] of Object.entries(FACETS)) {
    const rows=enabledRows(entry,key);
    if (!rows.length) continue;
    lines.push('## '+title,'');
    for (const row of rows) {
      lines.push('### '+(isMemory(key)?'Age '+row.age:row.label),'');
      if (row.summary) lines.push(row.summary,'');
      lines.push(row.text,'');
      if (row.voice) lines.push(row.voice,'');
      if (row.example) lines.push('> '+row.example.replaceAll('\n','\n> '),'');
    }
  }
  return lines.join('\n');
}
