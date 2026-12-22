import assert from 'node:assert/strict';
import {richMenu,richDescription} from '../src/rich-menu.js';
const result=richMenu('Menu',[
  {number:1,option:{label:'CHATGPT PLUS\nSharing · *15K*\nPrivate · *50K*'}},
  {number:2,option:{label:'30 DAY\n16K · Ready'}},
],null,'Halaman 1 / 2');
assert.match(result,/<td>Sharing<\/td><td><b>15K<\/b><\/td>/);
assert.match(result,/<td>16K · Ready<\/td>/);
assert.match(result,/Halaman 1 \/ 2/);
assert.match(richDescription('Harga: 16K\nStok: 71\n\n*Deskripsi*\nAkun <script>'),/<table bordered striped>/);
assert(!richDescription('Akun <script>').includes('<script>'));
console.log('Rich menu price columns, detail tables, pagination and escaping passed.');
