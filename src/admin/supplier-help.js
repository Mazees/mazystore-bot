import { supplierFields } from './supplier-workflow.js';

export const supplierPropertyHelp = {
  name:'Nama yang tampil di menu supplier atau nama yang diambil dari data katalog, tergantung bagian yang sedang kamu isi.',
  baseUrl:'Domain HTTPS API, tanpa path. Isi https://supplier.example.com di sini, lalu tulis /v1/products pada path blok katalog.',
  authHeader:'Nama header tempat API key dikirim. Gunakan Authorization untuk Bearer, atau X-API-Key bila dokumentasi memintanya.',
  authPrefix:'Teks sebelum API key. Untuk Authorization pakai "Bearer " dengan spasi di akhir. Untuk X-API-Key biarkan kosong.',
  apiKey:'Kunci akses dari supplier. Isi di chat pribadi admin. Nilai ini bisa dipakai juga melalui {{apiKey}}.',
  maxQuantity:'Jumlah maksimal unit per pesanan. Jika kosong, profil memakai 100, mengikuti juga batas toko dan stok supplier.',
  orderFee:'Biaya tetap dalam rupiah untuk satu pesanan, ditambahkan sekali ke total modal. Jika tidak ada, kosongkan atau isi 0.',
  method:'Metode HTTP dari dokumentasi. GET umumnya membaca data. POST mengirim permintaan dengan body. Buat pesanan memakai POST.',
  path:'Rute setelah domain, dimulai dengan /. Bisa memuat query atau parameter seperti /orders/{{providerId}}.',
  headers:'Objek header tambahan untuk satu request. Contoh {"Authorization":"Bearer {{vars.token}}"}. Header ini bisa menggantikan header autentikasi profil.',
  query:'Objek parameter URL. Contoh {"ref":"{{reference}}"} untuk mencari pesanan berdasarkan ID Mazy.',
  body:'Data yang dikirim pada POST. Contoh {"variant_id":"{{numericSku}}","qty":"{{quantity}}","ref":"{{reference}}"}. Kosongkan pada GET.',
  bodyType:'Format body POST. Gunakan json jika API menerima JSON, atau form untuk application/x-www-form-urlencoded. Default json.',
  amount:'Jalur ke saldo deposit yang bisa dibelanjakan dalam rupiah. Untuk {"data":{"balance":150000}}, isi data.balance.',
  items:'Jalur ke array produk pada respons. Gunakan data.items untuk array di dalam data, atau $ jika respons langsung berupa array.',
  children:'Jalur ke array varian di dalam setiap produk. Isi variants untuk struktur products[].variants[]. Kosongkan jika daftar sudah berupa varian.',
  parentName:'Field nama pada produk induk, misalnya name. Digabung dengan nama varian ketika memakai children.',
  sku:'Field ID varian yang digunakan saat membeli, misalnya variant_id. Saat menautkan katalog, pilih ID varian supplier tersebut.',
  price:'Field modal per unit dalam rupiah, misalnya price. Mazy menambahkan biaya dan untung varian untuk menghitung harga jual buyer.',
  stock:'Field jumlah stok yang siap dikirim, misalnya stock. Gunakan field yang berisi angka jumlah unit.',
  unitFee:'Field biaya tambahan per unit dalam rupiah. Jika tidak ada, kosongkan.',
  tiers:'Jalur ke array harga grosir dalam satu varian, misalnya tiers. Isi juga tierQuantity dan tierPrice.',
  tierQuantity:'Field jumlah minimum dalam satu tingkat harga grosir, misalnya min_qty.',
  tierPrice:'Field harga per unit dalam satu tingkat grosir, misalnya price. Mazy memilih tingkat dengan minimum tertinggi yang memenuhi jumlah checkout.',
  state:'Jalur ke field status pada respons supplier, misalnya status atau data.status.',
  id:'Jalur ke ID order supplier, misalnya order_id. Hasilnya dipakai sebagai {{providerId}} pada request berikutnya.',
  success:'Nilai persis yang menandakan pesanan selesai dan barang siap dikirim, misalnya completed.',
  pending:'Nilai persis yang menandakan order masih diproses, misalnya processing. Mazy mengecek lagi lewat blok status.',
  failed:'Nilai persis untuk kegagalan final dari supplier, misalnya failed. Gunakan status yang memang menandakan order gagal.',
  delivery:'Jalur ke teks atau array hasil kiriman, misalnya accounts. Jika elemennya objek, tentukan juga deliveryItem.',
  deliveryItem:'Jalur ke isi barang di tiap item, misalnya data untuk accounts[].data.',
  skipItem:'Jalur ke penanda untuk melewati item. Jika nilainya boolean true, item tidak dikirim. Contoh replaced.',
  requireItemCount:'Isi true jika jumlah item valid harus sama dengan jumlah yang dibeli. Default false.',
  replayOnMissingId:'Isi true hanya jika supplier menjamin request ulang dengan ref dan payload yang sama tidak mendebit dua kali. Payload perlu batas modal, dan blok status memakai providerId.',
  rejectedStatuses:'Daftar kode HTTP 4xx yang didokumentasikan sebagai penolakan final pembelian pertama. Gunakan array angka, misalnya [400,409] jika kedua kode itu memang final pada API tersebut.',
};

const requestKeys = ['method','path','headers','query','body','bodyType'];
const fieldLines=(keys,descriptions=supplierPropertyHelp)=>keys.map(key=>'- `'+key+'` — '+descriptions[key]).join('\n');

export const supplierHelpTopics = {
  connection:{label:'Koneksi & HTTP',text:[
    '**Koneksi dan request HTTP**',
    fieldLines(Object.keys(supplierFields.connection).filter(key=>key!=='name')),
    '- `name` — Nama profil yang muncul di Telegram, misalnya Supplier Utama.',
    fieldLines(requestKeys),
    'GET tidak memakai body. Untuk POST form, pakai nilai sederhana seperti teks atau angka.',
  ].join('\n\n')},
  catalog:{label:'Saldo & Katalog',text:[
    '**Saldo dan katalog**',
    fieldLines(['amount','items','children','parentName','sku','price','stock','unitFee','tiers','tierQuantity','tierPrice']),
    '- `name` — Field nama varian di respons. Jika kosong, Mazy menampilkan kode SKU.',
    'Gunakan jalur dengan titik, misalnya data.products. Untuk daftar bertingkat, isi items dengan products, children dengan variants, dan sku dengan field ID di dalam setiap varian.',
  ].join('\n\n')},
  order:{label:'Pembelian & Hasil',text:[
    '**Buat pesanan, cek status, dan hasil**',
    fieldLines(['state','id','success','pending','failed','delivery','deliveryItem','skipItem','requireItemCount','replayOnMissingId','rejectedStatuses']),
    'Pada pembelian, teruskan {{reference}} sebagai ID pesanan Mazy. Blok cek status mencari dengan {{reference}} atau {{providerId}}, sesuai kemampuan API supplier.',
  ].join('\n\n')},
  variables:{label:'Variabel & Request Pendahuluan',text:[
    '**Variabel dan request pendahuluan**',
    '- `{{sku}}` — SKU supplier sebagai teks. `{{numericSku}}` — SKU berbentuk angka.',
    '- `{{quantity}}` — Jumlah beli. `{{maxUnitPrice}}` — Batas modal per unit dari cadangan pesanan.',
    '- `{{reference}}` — ID order Mazy. `{{providerId}}` — ID order yang dikembalikan supplier.',
    '- `{{apiKey}}` — API key profil. `{{vars.token}}` — Nilai token dari request pendahuluan.',
    '- `prepare` — Daftar request pendahuluan untuk semua blok. `before` — Daftar request pendahuluan khusus satu blok. Maksimal tiga request per daftar.',
    '- `capture` — Pasangan nama variabel dan jalur respons. Contoh {"token":"data.access_token"} menyimpan nilai untuk {{vars.token}}.',
    'Contoh alur: request pendahuluan mengambil token, lalu request utama mengirim header Authorization dengan nilai Bearer {{vars.token}}. Tempatkan pembelian hanya di blok Buat pesanan.',
  ].join('\n\n')},
};

export function supplierFieldHelp(block,key) {
  if (key==='name') return block==='connection' ? 'Nama profil yang muncul di menu Supplier API.' : 'Field nama varian yang ditampilkan. Jika kosong, Mazy menampilkan SKU.';
  return supplierPropertyHelp[key];
}
