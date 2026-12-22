import assert from 'node:assert/strict';
import {richMenu,richDescription} from '../src/rich-menu.js';
const result=richMenu('Menu',[
  {number:1,option:{label:'CHATGPT PLUS\nSharing · *Rp15.000*\nPrivate · *Rp50.000*'}},
  {number:2,option:{label:'30 DAY\nRp16.000 · Ready'}},
],null,'Halaman 1 / 2');
assert.match(result,/<td>Sharing<\/td><td><b>Rp15\.000<\/b><\/td>/);
assert.match(result,/<td>Rp16\.000 · Ready<\/td>/);
assert.match(result,/Halaman 1 \/ 2/);
assert.match(richDescription('Harga: Rp16.000\nStok: 71\n\n*Deskripsi*\nAkun <script>'),/<table bordered striped>/);
assert(!richDescription('Akun <script>').includes('<script>'));
console.log('Rich menu price columns, detail tables, pagination and escaping passed.');

const {catalogTableRow}=await import('../src/catalog-prices.js');
const manual={name:'Manual',price:16000,ready:1,delivery_mode:'manual'};
assert.deepEqual(catalogTableRow(manual,new Map()),{name:'Manual',price:'Rp16.000',stock:'✅'});
assert.equal(catalogTableRow({...manual,ready:0},new Map()).stock,'❌');
assert.equal(catalogTableRow({...manual,delivery_mode:'auto',stock_available:7},new Map()).stock,'7');
assert.equal(catalogTableRow({...manual,delivery_mode:'auto',stock_available:0},new Map()).stock,'❌');
const supplier={...manual,id:1,supplier_id:2,supplier_markup:1000};
assert.deepEqual(catalogTableRow(supplier,new Map([[1,{total:18000,stock:71}]])),{name:'Manual',price:'Rp18.000',stock:'71'});
assert.equal(catalogTableRow(supplier,new Map()).stock,'❌');
const catalogHtml=richMenu('Katalog',[{number:11,option:{type:'variant',label:'Manual',catalogRows:[catalogTableRow(manual,new Map())]}}]);
assert.match(catalogHtml,/<th>Harga<\/th><th>Stok<\/th>/);
assert.match(catalogHtml,/<td align="center">11<\/td><td>Manual<\/td><td>Rp16.000<\/td><td>✅<\/td>/);
console.log('Catalog stock indicators and full rupiah prices passed.');

const adminHome=richMenu('Admin',[{number:1,option:{label:'Pesanan'}},{number:2,option:{label:'Katalog'}}]);
assert(!adminHome.includes('<th>Harga</th>'));
const categories=richMenu('AKUN AI',[{number:1,option:{type:'category',label:'CHATGPT PLUS\nPrivate · Rp50.000',catalogRows:[{name:'Private',price:'Rp50.000',stock:'✅'}]}}]);
assert.match(categories,/<td align="center">1<\/td><td>CHATGPT PLUS<\/td>/);
assert(!categories.includes('Private'));
assert(!categories.includes('<th>Harga</th>'));
assert(!categories.includes('<th>Stok</th>'));
console.log('Category names only and unpriced navigation menus passed.');
