const byId = id => document.getElementById(id);
const numbers = new Intl.NumberFormat();
const compact = new Intl.NumberFormat(undefined,{notation:'compact',maximumFractionDigits:1});
const hour = new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit'});
const day = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'});
const moment = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const states = {queued:'Queued',running:'Running',done:'Completed',failed:'Failed',cancelled:'Cancelled',expired:'Expired',interrupted:'Interrupted'};
const kinds = {chat:'Draft generation',embed:'Reference indexing'};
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

let received=null, selectedBin=null, recentKey='';
function describeBin(u,i) {
  const b=u.series[i], start=moment.format(b.at*1000), end=Math.min(b.at+u.bucketSeconds,Math.floor(Date.now()/1000));
  const endLabel=(u.bucketSeconds>=86400?moment:hour).format(Math.max(end,b.at)*1000);
  return start+' – '+endLabel+' · '+count(b.inputTokens)+' input · '+count(b.outputTokens)+' output · '+count(b.operations)+' '+(b.operations===1?'operation':'operations');
}
function chooseBin(i,focus=false) {
  const u=received?.usage;
  if (!u || !u.series[i]) return;
  selectedBin=i;
  Array.from(byId('bars').children).forEach((el,index)=>{
    el.classList.toggle('selected',index===i); el.tabIndex=index===i?0:-1;
  });
  set('chart-reading',describeBin(u,i));
  if (focus) byId('bars').children[i].focus({preventScroll:true});
}
function renderChart(u) {
  const box=byId('bars'), values=u.series, tokens=byId('measure').value==='tokens';
  const maximum=Math.max(1,...values.map(b=>tokens?b.inputTokens+b.outputTokens:b.operations));
  const step=10**Math.floor(Math.log10(maximum)), top=Math.ceil(maximum/step)*step;
  set('top-value',compact.format(top)); set('mid-value',top>1?compact.format(top/2):'');
  set('unit',u.bucketSeconds===3600?'Hourly':u.bucketSeconds===21600?'6-hour intervals':'Daily');
  if (box.children.length!==values.length) {
    box.replaceChildren();
    values.forEach((_,i)=>{
      const el=make('button',undefined,'bar'); el.type='button';
      el.append(make('span',undefined,'bar-in'),make('span',undefined,'bar-out'));
      el.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse') chooseBin(i);});
      el.addEventListener('click',()=>chooseBin(i)); el.addEventListener('focus',()=>chooseBin(i));
      el.addEventListener('keydown',event=>{
        const direction={ArrowLeft:Math.max(0,i-1),ArrowRight:Math.min(values.length-1,i+1),Home:0,End:values.length-1}[event.key];
        if (direction!==undefined) { event.preventDefault(); chooseBin(direction,true); }
      });
      box.append(el);
    });
  }
  values.forEach((b,i)=>{
    const el=box.children[i], a=tokens?b.inputTokens:b.operations, out=tokens?b.outputTokens:0;
    el.children[0].style.height=(a/top*100)+'%'; el.children[1].style.height=(out/top*100)+'%';
    el.classList.toggle('idle',a+out===0); el.setAttribute('aria-label',describeBin(u,i));
  });
  const label=u.bucketSeconds>=86400?day:moment;
  set('date-start',label.format(u.from*1000)); set('date-end','Now');
  if (selectedBin===null || selectedBin>=values.length) selectedBin=values.length-1;
  chooseBin(selectedBin);
}
function renderRecent(u) {
  const filter=byId('op-filter').value, signature=JSON.stringify([u.recent,filter]);
  if (recentKey===signature) return;
  recentKey=signature;
  const rows=u.recent.filter(row=>filter==='all'||row.kind===filter), table=byId('recent');
  table.replaceChildren();
  for (const row of rows) {
    const line=make('tr');
    const timestamp=make('time',moment.format(row.at*1000)); timestamp.dateTime=new Date(row.at*1000).toISOString();
    const when=make('td'); when.append(timestamp);
    const tag=make('span',states[row.state]||row.state,'op-state'); tag.dataset.state=row.state;
    const state=make('td'); state.append(tag);
    line.append(when,make('td',kinds[row.kind]||row.kind),state,make('td',count(row.inputTokens)),
      make('td',count(row.outputTokens)),make('td',duration(row.runSeconds))); table.append(line);
  }
  byId('empty-log').hidden=rows.length>0;
  set('empty-log',u.recent.length?'No matching entries among the 30 most recent operations.':'No shared GPU operations in this period.');
}

export function showHistory(usage) {
  if (received?.usage.period !== usage.period) selectedBin = null;
  received = {usage};
  renderChart(usage);
  renderRecent(usage);
  const t = usage.totals;
  set('history-summary', count(t.drafts) + ' draft requests · ' + count(t.embeddings) + ' indexing requests · ' +
      count(t.completed) + ' completed · ' + count(t.unsuccessful) + ' unsuccessful');
  set('trend-period', {'24h':'Last 24 hours','7d':'Last 7 days','30d':'Last 30 days'}[usage.period]);
}
export function clearHistory() {
  received=null; selectedBin=null; recentKey='';
  byId('bars').replaceChildren(); byId('recent').replaceChildren();
  for(const id of ['history-summary','top-value','mid-value','date-start','date-end','chart-reading','unit','trend-period']) set(id,'');
  byId('empty-log').hidden=false; set('empty-log','Loading activity…');
}
byId('measure').addEventListener('change',()=>{if(received) renderChart(received.usage);});
byId('op-filter').addEventListener('change',()=>{if(received) renderRecent(received.usage);});
