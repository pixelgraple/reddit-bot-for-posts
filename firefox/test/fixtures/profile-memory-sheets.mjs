// Build both old and expanded editions from the same published originals.
// Short, uniquely searchable additions keep storage and UI tests independent of release prose.
export function legacySheet(source,version=2) {
  const sheet=structuredClone(source);
  sheet.schema=version;
  for (const group of ['childhood','adult']) {
    sheet[group]=sheet[group].slice(0,12);
    for (const row of sheet[group]) delete row.id;
  }
  if (version===1) {
    for (const group of ['personality','life','childhood','adult']) {
      for (const row of sheet[group]) {
        row.text=row.summary;
        delete row.summary;
        delete row.voice;
      }
    }
    for (const row of sheet.typing) delete row.example;
  }
  return sheet;
}

export function expandedSheet(source) {
  const sheet=legacySheet(source);
  sheet.schema=3;
  for (const group of ['childhood','adult']) {
    const rows=sheet[group], counts=new Map();
    for (const [index,row] of rows.entries()) {
      row.id='original-'+String(index).padStart(2,'0');
      counts.set(row.age,(counts.get(row.age)??0)+1);
    }
    for (const [age,count] of counts) {
      for (let number=count+1; number<=6; number++) {
        const id='age-'+age+'-'+number;
        rows.push({id,age,summary:'A sample at age '+age+', memory '+number+'.',
          text:'This sample belongs to '+sheet.id+' at '+group+'-'+id+'.\n\nIts searchable detail is token-'+sheet.id+'-'+group+'-'+id+'.'});
      }
    }
  }
  return sheet;
}
