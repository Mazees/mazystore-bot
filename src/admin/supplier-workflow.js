import { randomUUID } from 'node:crypto';
import { profileFrom, supplierFault } from '../supplier-profile.js';
import { yonzappProfile } from '../supplier-presets.js';

export const supplierBlocks = {
  connection:{label:'Koneksi',example:{name:'Nama Supplier',baseUrl:'https://supplier.example.com',authHeader:'Authorization',authPrefix:'Bearer ',apiKey:'ISI_KEY',maxQuantity:20}},
  balance:{label:'Saldo',example:{method:'GET',path:'/wallet',amount:'data.balance'}},
  catalog:{label:'Katalog',example:{method:'GET',path:'/products',items:'data.items',sku:'code',price:'price',stock:'stock',name:'name'}},
  purchase:{label:'Buat pesanan',example:{method:'POST',path:'/orders',body:{sku:'{{sku}}',qty:'{{quantity}}',ref:'{{reference}}'},state:'status',id:'id',success:'done',pending:'pending',failed:'failed',delivery:'items'}},
  status:{label:'Cek status & hasil',example:{method:'GET',path:'/orders?ref={{reference}}',state:'status',success:'done',pending:'pending',failed:'failed',delivery:'items'}},
};
export const supplierFields = {
  connection:{name:'Nama',baseUrl:'Domain HTTPS',authHeader:'Header API key',authPrefix:'Awalan header',apiKey:'API key',maxQuantity:'Batas jumlah',orderFee:'Biaya per order'},
  balance:{method:'Metode HTTP',path:'Path',amount:'Field saldo'},
  catalog:{method:'Metode HTTP',path:'Path',items:'Daftar produk',children:'Daftar varian di dalam produk',parentName:'Nama produk induk',sku:'Field SKU',name:'Field nama varian',price:'Field modal',stock:'Field stok',unitFee:'Field biaya per unit',tiers:'Daftar harga grosir',tierQuantity:'Field jumlah minimum grosir',tierPrice:'Field harga grosir'},
  purchase:{path:'Path',body:'Body JSON',state:'Field status',id:'Field ID order supplier',success:'Status berhasil',pending:'Status diproses',failed:'Status gagal',delivery:'Field hasil',deliveryItem:'Field isi barang',skipItem:'Field abaikan barang',requireItemCount:'Cek jumlah barang',replayOnMissingId:'Retry dengan referensi sama',rejectedStatuses:'Kode HTTP penolakan final'},
  status:{method:'Metode HTTP',path:'Path',body:'Body JSON',state:'Field status',id:'Field ID order supplier',success:'Status berhasil',pending:'Status diproses',failed:'Status gagal',delivery:'Field hasil',deliveryItem:'Field isi barang',skipItem:'Field abaikan barang',requireItemCount:'Cek jumlah barang'},
};
const jsonFields=new Set(['body','maxQuantity','orderFee','requireItemCount','replayOnMissingId','rejectedStatuses']);

const connectionFields=['name','baseUrl','apiKey','authHeader','authPrefix','maxQuantity','orderFee'];
const draftKey=owner=>'supplier:draft:'+owner;

export class SupplierWorkflow {
  constructor(local) { this.local=local; }

  begin(owner,profile={},id=randomUUID(),revision) {
    const draft={id,revision,profile};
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
    let profile;
    if (block==='yonzapp') {
      if (!/^iyz_[a-zA-Z0-9_-]+$/.test(input)) throw supplierFault('SUPPLIER_CONFIG','Masukkan API key Yonzapp yang diawali iyz_.');
      profile=yonzappProfile(input);
    } else {
      let value;
      try { value=JSON.parse(input); } catch { throw supplierFault('SUPPLIER_CONFIG','Isi blok dengan objek JSON yang valid.'); }
      if (!value || typeof value!=='object' || Array.isArray(value) || !Object.hasOwn(supplierBlocks,block)) {
        throw supplierFault('SUPPLIER_CONFIG','Isi blok dengan objek JSON yang sesuai.');
      }
      profile=block==='connection'
        ? {...draft.profile,...Object.fromEntries(connectionFields.filter(key=>Object.hasOwn(value,key)).map(key=>[key,value[key]]))}
        : {...draft.profile,[block]:value};
    }
    if (JSON.stringify(profile).length>10000) throw supplierFault('SUPPLIER_CONFIG','Konfigurasi maksimal 10.000 karakter.');
    this.local.authSet(draftKey(owner),{...draft,profile});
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
        this.local.authSet(draftKey(owner),{...draft,profile:next});
        return;
      }
      this.replace(owner,id,block,JSON.stringify(next));
    } else {
      this.replace(owner,id,block,JSON.stringify(next));
    }
  }

  configured(owner,id) { return profileFrom(JSON.stringify(this.get(owner,id).profile)); }
  clear(owner,id) {
    if (this.local.authGet(draftKey(owner))?.id===id) this.local.authSet(draftKey(owner),null);
  }
}
