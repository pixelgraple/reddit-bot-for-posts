export const LIBRARY_KEY = 'fictionalProfileLibrary';
export const PROFILE_SOURCE = 'https://raw.githubusercontent.com/pixelgraple/reddit-bot-for-posts/v2.5.0/profiles/';
export const PROFILE_PAGE = 'https://github.com/pixelgraple/reddit-bot-for-posts/tree/v2.5.0/profiles';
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
  if (p.schema !== 1 || p.fictional !== true) throw Error('Unsupported reference sheet.');
  const seen = new Set();
  for (const [group,count] of Object.entries(sizes)) {
    if (!Array.isArray(p[group]) || p[group].length !== count) throw Error('Incomplete profile section: ' + FACETS[group]);
    for (const row of p[group]) {
      if (!row || !string(row.text,600) || seen.has(row.text)) throw Error('Missing or duplicate profile entry.');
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
  if (data.schema !== 1 || !Array.isArray(data.profiles) || !data.profiles.length || data.profiles.length > 200) throw Error('Invalid GitHub catalog.');
  const ids = new Set();
  for (const item of data.profiles) {
    checkHeader(item);
    if (ids.has(item.id) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw Error('Invalid GitHub catalog entry.');
    if (!Array.isArray(item.typingExamples) || item.typingExamples.length !== sizes.typing ||
        !item.typingExamples.every(row => row && string(row.label,90) && string(row.example,240))) throw Error('Invalid catalog writing examples.');
    ids.add(item.id);
  }
  return data.profiles;
}
export async function downloadSheet(item) {
  checkHeader(item);
  const data = await fetchBytes(item.id + '.json', 64000);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)), n=>n.toString(16).padStart(2,'0')).join('');
  if (hash !== item.sha256) throw Error('The downloaded sheet does not match the catalog. Please retry.');
  const sheet = validateSheet(JSON.parse(new TextDecoder().decode(data)));
  if (['id','name','age','role','group','summary'].some(key=>sheet[key]!==item[key])) throw Error('The downloaded profile differs from its listing.');
  return sheet;
}
export const IMPORTED_FILE = '@file';
export const emptyLibrary = () => ({active:null,items:{},file:null});
export const activeEntry = library => library?.items?.[library.active] || null;
export async function refreshInstalledExamples(store) {
  const saved = await store.get(LIBRARY_KEY);
  if (!Object.values(saved?.items ?? {}).some(entry => entry.sheet.typing.some(row => !row.example))) return;
  const catalog = await fetchCatalog();
  return store.updateLibrary(library => {
    let changed = false;
    for (const item of catalog) {
      const installed = library.items[item.id];
      if (!installed) continue;
      for (const row of installed.sheet.typing) {
        const match = item.typingExamples.find(sample => sample.label === row.label);
        if (!row.example && match) { row.example = match.example; changed = true; }
      }
    }
    return changed;
  });
}
export function activeReference(library) {
  return library?.active === IMPORTED_FILE && library.file ? {file:library.file} : activeEntry(library);
}
export function referenceIdentity(source) {
  if (source?.file) return 'file:' + source.file.hash;
  return source?.sheet ? JSON.stringify([source.sheet.id,[...source.off].sort()]) : 'personal';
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
  const voice=['personality','typing','typos'].flatMap(key=>enabledRows(entry,key).map(row=>row.text));
  const examples=enabledRows(entry,'typing').map(row=>row.example).filter(Boolean);
  const sections=['life','childhood','adult'].flatMap(key=>enabledRows(entry,key).map(row=>({
    heading:isMemory(key) ? (key==='childhood'?'Childhood':'Adulthood')+' · age '+row.age : row.label, text:row.text
  }))).map((row,id)=>({...row,id}));
  return {voice,examples,sections,hasTypos:enabledRows(entry,'typos').length>0};
}
export function exportSheet(entry) {
  const p=entry.sheet;
  const lines=['# '+p.name,'',p.role+' · age '+p.age+' · fictional character',''];
  for (const [key,title] of Object.entries(FACETS)) {
    const rows=enabledRows(entry,key);
    if (rows.length) lines.push('## '+title,'',...rows.map(row=>'- '+(isMemory(key)?'Age '+row.age:row.label)+' — '+row.text+(row.example?'\n  > '+row.example.replaceAll('\n','\n  > '):'')),'');
  }
  return lines.join('\n');
}
