import {createHash} from 'node:crypto';
import {readdir, readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {validateSheet} from '../firefox/extension/personas.mjs';

export async function catalog() {
  const folder = new URL('./', import.meta.url);
  const names = (await readdir(folder)).filter(name => name.endsWith('.json') && name !== 'catalog.json').sort();
  const profiles = [];
  for (const file of names) {
    const bytes = await readFile(new URL(file, folder));
    const {id,name,role,group,age,summary,typing} = validateSheet(JSON.parse(bytes));
    if (file !== id + '.json') throw Error('Sheet filename and ID differ: ' + file);
    const typingExamples = typing.map(({label,example}) => ({label,example}));
    profiles.push({id,name,role,group,age,summary,sha256:createHash('sha256').update(bytes).digest('hex'),typingExamples});
  }
  return {schema:1,profiles};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeFile(new URL('catalog.json',import.meta.url), JSON.stringify(await catalog(), null, 2) + '\n');
}
