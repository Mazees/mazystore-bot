import { readFile } from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { D1Rest } from '../src/d1.js';
const db=new D1Rest(loadConfig());
const name='0013_supplier_delivery_template.sql';
const columns=await db.prepare('PRAGMA table_info(variants)').all();
if(!columns.results.some(column=>column.name==='delivery_template')){
  await db.prepare(await readFile(new URL('../worker/migrations/'+name,import.meta.url),'utf8')).run();
}
const tracking=await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations'").first();
if(tracking && !await db.prepare('SELECT id FROM d1_migrations WHERE name=?').bind(name).first()){
  await db.prepare('INSERT INTO d1_migrations(name) VALUES (?)').bind(name).run();
}
console.log('D1 supplier delivery template migration ready.');
