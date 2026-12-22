import { randomUUID } from 'node:crypto';
import { profileFrom, supplierFault } from '../supplier-profile.js';

export const supplierBlocks = {
  connection:{label:'Koneksi',example:{name:'Nama Supplier',baseUrl:'https://supplier.example.com',authHeader:'Authorization',authPrefix:'Bearer ',apiKey:'ISI_KEY',maxQuantity:20}},
  balance:{label:'Saldo',example:{method:'GET',path:'/wallet',amount:'data.balance'}},
  catalog:{label:'Katalog',example:{method:'GET',path:'/products',items:'data.items',sku:'code',price:'price',stock:'stock',name:'name'}},
  purchase:{label:'Buat pesanan',example:{method:'POST',path:'/orders',body:{sku:'{{sku}}',qty:'{{quantity}}',ref:'{{reference}}'},state:'status',id:'id',success:'done',pending:'pending',failed:'failed',delivery:'items'}},
  status:{label:'Cek status & hasil',example:{method:'GET',path:'/orders?ref={{reference}}',state:'status',success:'done',pending:'pending',failed:'failed',delivery:'items'}},
};

export const supplierExampleProfile = {
  ...supplierBlocks.connection.example,
  balance:supplierBlocks.balance.example,
  catalog:supplierBlocks.catalog.example,
  purchase:supplierBlocks.purchase.example,
  status:supplierBlocks.status.example,
};

export const supplierGuide = [
  '**Atur supplier dari Telegram**',
  '1. Pilih **Tambah supplier**, lalu **Susun alur supplier** atau **Impor Profil JSON**. Isi semua bagian sesuai dokumentasi API supplier.',
  '2. **Koneksi** memuat nama profil, domain HTTPS, dan autentikasi. Masukkan API key hanya di chat pribadi admin.',
  '3. **Saldo** memetakan saldo deposit yang bisa dibelanjakan. **Katalog** memetakan daftar produk, SKU, modal, dan stok. Jika varian ada di dalam produk, isi juga field daftar varian.',
  '4. **Buat pesanan** mengirim SKU, jumlah, dan referensi Mazy. **Cek status & hasil** memeriksa hasil lewat referensi Mazy atau ID transaksi supplier, lalu mengambil barang saat berhasil.',
  '5. Tekan **Tes Saldo & Katalog** dan simpan profil. Buka detail varian Mazy → **Hubungkan supplier**, pilih SKU, lalu masukkan untung per unit dalam rupiah. Harga jual dihitung saat daftar katalog dibuka dari harga supplier, biaya, dan untung.',
  'Gunakan **Request pendahuluan** untuk autentikasi atau lookup. Hasilnya bisa dipakai oleh request berikutnya. Checkout mencadangkan modal. Pembelian ke supplier baru dikirim setelah pembayaran buyer terverifikasi.',
].join('\n\n');

export function supplierJSON(value) {
  return '```json\n'+JSON.stringify(value,null,2)+'\n```';
}
export const supplierFields = {
  connection:{name:'Nama',baseUrl:'Domain HTTPS',authHeader:'Header API key',authPrefix:'Awalan header',apiKey:'API key',maxQuantity:'Batas jumlah',orderFee:'Biaya per order'},
  balance:{method:'Metode HTTP',path:'Path',amount:'Field saldo'},
  catalog:{method:'Metode HTTP',path:'Path',items:'Daftar produk',children:'Daftar varian di dalam produk',parentName:'Nama produk induk',sku:'Field SKU',name:'Field nama varian',price:'Field modal',stock:'Field stok',unitFee:'Field biaya per unit',tiers:'Daftar harga grosir',tierQuantity:'Field jumlah minimum grosir',tierPrice:'Field harga grosir'},
  purchase:{path:'Path',body:'Body JSON',state:'Field status',id:'Field ID order supplier',success:'Status berhasil',pending:'Status diproses',failed:'Status gagal',delivery:'Field hasil',deliveryItem:'Field isi barang',skipItem:'Field abaikan barang',requireItemCount:'Cek jumlah barang',replayOnMissingId:'Retry dengan referensi sama',rejectedStatuses:'Kode HTTP penolakan final'},
  status:{method:'Metode HTTP',path:'Path',body:'Body JSON',state:'Field status',id:'Field ID order supplier',success:'Status berhasil',pending:'Status diproses',failed:'Status gagal',delivery:'Field hasil',deliveryItem:'Field isi barang',skipItem:'Field abaikan barang',requireItemCount:'Cek jumlah barang'},
};
for (const [key,fields] of Object.entries(supplierFields)) {
  if (key==='connection') continue;
  Object.assign(fields,{headers:'Header tambahan',query:'Parameter query',bodyType:'Format body (json/form)'});
  if (key!=='purchase' && key!=='status') fields.body='Body';
}
const jsonFields=new Set(['headers','query','body','maxQuantity','orderFee','requireItemCount','replayOnMissingId','rejectedStatuses']);

const connectionFields=['name','baseUrl','apiKey','authHeader','authPrefix','maxQuantity','orderFee','prepare'];
const draftKey=owner=>'supplier:draft:'+owner;

export class SupplierWorkflow {
  constructor(local) { this.local=local; }

  begin(owner,profile={},id=randomUUID(),revision,ai=false,supplierId=id) {
    const draft={id,revision,profile,ai,supplierId,tested:false};
    this.local.authSet(draftKey(owner),draft);
    return draft;
  }

  get(owner,id) {
    const draft=this.local.authGet(draftKey(owner));
    if (draft?.id!==id) throw supplierFault('SUPPLIER_CONFIG','Draft supplier sudah diganti. Buka Pengaturan → Supplier API.');
    return draft;
  }

  replace(owner,id,block,input) {
    const draft=this.get(owner,id);
    let value;
    try { value=JSON.parse(input); } catch { throw supplierFault('SUPPLIER_CONFIG','Isi blok dengan objek JSON yang valid.'); }
    if (!value || typeof value!=='object' || Array.isArray(value) || !Object.hasOwn(supplierBlocks,block)) {
      throw supplierFault('SUPPLIER_CONFIG','Isi blok dengan objek JSON yang sesuai.');
    }
    const profile=block==='connection'
      ? {...draft.profile,...Object.fromEntries(connectionFields.filter(key=>Object.hasOwn(value,key)).map(key=>[key,value[key]]))}
      : {...draft.profile,[block]:value};
    if(draft.ai && profile.baseUrl!==draft.profile.baseUrl)profile.apiKey='';
    if (JSON.stringify(profile).length>10000) throw supplierFault('SUPPLIER_CONFIG','Konfigurasi maksimal 10.000 karakter.');
    this.local.authSet(draftKey(owner),{...draft,profile,tested:false});
  }

  replaceField(owner,id,block,field,input) {
    if (!Object.hasOwn(supplierFields[block] || {},field)) throw supplierFault('SUPPLIER_CONFIG','Field blok tidak valid.');
    const {profile}=this.get(owner,id);
    const current=block==='connection' ? profile : profile[block] || (block==='purchase' ? {method:'POST'} : {});
    let value=input;
    if (jsonFields.has(field) && input!=='-') {
      try { value=JSON.parse(input); } catch { throw supplierFault('SUPPLIER_CONFIG','Nilai perlu format JSON.'); }
    }
    if (field==='method' && !['GET','POST'].includes(input)) throw supplierFault('SUPPLIER_CONFIG','Pilih GET atau POST.');
    const next={...current,[field]:value};
    if (input==='-') delete next[field];
    if (block==='connection') {
      if (input==='-') {
        const draft=this.get(owner,id);
        if(draft.ai && field==='baseUrl')next.apiKey='';
        this.local.authSet(draftKey(owner),{...draft,profile:next,tested:false});
        return;
      }
      this.replace(owner,id,block,JSON.stringify(next));
    } else {
      this.replace(owner,id,block,JSON.stringify(next));
    }
  }

  markTested(owner,id,profile) {
    const draft=this.get(owner,id);
    if(JSON.stringify(this.configured(owner,id))!==JSON.stringify(profile))throw supplierFault('SUPPLIER_CONFIG','Draf berubah saat diuji. Jalankan tes kembali.');
    if(draft.ai)this.local.authSet(draftKey(owner),{...draft,tested:true});
  }

  requests(owner,id,block) {
    const {profile}=this.get(owner,id);
    const steps=block==='connection' ? profile.prepare : profile[block]?.before;
    return Array.isArray(steps) ? steps : [];
  }

  editRequest(owner,id,block,index,action,input) {
    const steps=[...this.requests(owner,id,block)];
    if (!Number.isInteger(index) || index<0 || index>steps.length || action!=='save' && index===steps.length) {
      throw supplierFault('SUPPLIER_CONFIG','Langkah sudah berubah. Buka kembali blok supplier.');
    }
    if (action==='save') {
      let value;
      try { value=JSON.parse(input); } catch { throw supplierFault('SUPPLIER_CONFIG','Kirim request pendahuluan sebagai objek JSON.'); }
      if (!value || typeof value!=='object' || Array.isArray(value)) throw supplierFault('SUPPLIER_CONFIG','Kirim request pendahuluan sebagai objek JSON.');
      steps[index]=value;
    } else if (action==='remove') steps.splice(index,1);
    else {
      const next=index+(action==='up' ? -1 : 1);
      if (next<0 || next>=steps.length) return;
      [steps[index],steps[next]]=[steps[next],steps[index]];
    }
    if (steps.length>3) throw supplierFault('SUPPLIER_CONFIG','Maksimal tiga request pendahuluan per blok.');
    const {profile}=this.get(owner,id);
    this.replace(owner,id,block,JSON.stringify(block==='connection' ? {prepare:steps} : {...profile[block],before:steps}));
  }

  configured(owner,id) { return profileFrom(JSON.stringify(this.get(owner,id).profile)); }
  clear(owner,id) {
    if (this.local.authGet(draftKey(owner))?.id===id) this.local.authSet(draftKey(owner),null);
  }
}
