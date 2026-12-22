import { money } from './render.js';

const id={type:'string',minLength:1,maxLength:120};
const sku={...id,maxLength:200};
const markup={type:'integer',minimum:0,maximum:9999999999};
const offset={type:'integer',minimum:0};
const choices=(...values)=>({type:'string',enum:values});
const match=(value,query)=>value.toLocaleLowerCase('id-ID').includes(query.trim().toLocaleLowerCase('id-ID'));

export function addSupplierTools(add,{api}) {
  const suppliers=api?.suppliers;
  if(!suppliers)return;
  const findSupplier=async supplierId=>{
    const current=supplierId && await suppliers.get(supplierId);
    if(!current)throw new Error('Supplier tidak ditemukan. Cari dengan list_suppliers.');
    return current;
  };
  const findVariant=async variantId=>{
    const {variants,categories}=await api.catalog();
    const variant=variants.find(item=>item.id===variantId);
    if(!variant)throw new Error('Varian tidak ditemukan. Cari dengan lihat_katalog.');
    const category=categories.find(item=>item.id===variant.category_id);
    return {...variant,label:[category?.name,variant.name].filter(Boolean).join(' › ')};
  };

  add('list_suppliers','Sedang membaca profil supplier…',
    'Cari profil supplier berdasarkan nama atau lihat rincian dengan supplierId. Jangan tampilkan ID internal kecuali diminta. Gunakan draft_supplier untuk membuat atau mengubah konfigurasi.',
    {supplierId:id,query:id,offset},[],async({supplierId,query='',offset=0})=>{
      if(supplierId){
        const row=await findSupplier(supplierId);
        const profile=suppliers.decode(row);
        const {variants}=await api.catalog();
        return {id:row.id,name:row.name,baseUrl:profile.baseUrl,
          linkedVariants:variants.filter(v=>v.supplier_id===row.id).length};
      }
      const rows=(await suppliers.list()).filter(row=>match(row.name,query));
      return {total:rows.length,items:rows.slice(offset,offset+20)};
    });

  add('find_supplier_items','Sedang mencari barang dan modal supplier…',
    'Baca katalog supplier aktif dan modal satu unit terkini. Gunakan SKU hasil tool ini saat menghubungkan varian. Tampilkan nama barang serta modal kepada admin. Minta dipilih jika ada lebih dari satu kandidat yang cocok.',
    {supplierId:id,query:id,offset},['supplierId'],async({supplierId,query='',offset=0})=>{
      const row=await findSupplier(supplierId);
      const items=(await suppliers.catalogOptions(supplierId)).filter(item=>match(item.name,query) || item.sku===query);
      return {supplier:row.name,total:items.length,items:items.slice(offset,offset+20)};
    });

  add('manage_variant_supplier',({action})=>({
    link:'Sedang menyiapkan sambungan varian supplier…',
    unlink:'Sedang memproses pelepasan supplier…',
    markup:'Sedang memproses perubahan untung per unit…',
  })[action],'Hubungkan (link), putuskan (unlink), atau ubah untung per unit (markup) pada varian Mazy Store. Ambil variantId dari lihat_katalog. Untuk link wajib pilih supplierId dan SKU dari find_supplier_items serta markup dalam rupiah. Untuk markup terima nol. Perubahan memerlukan konfirmasi.',
  {action:choices('link','unlink','markup'),variantId:id,supplierId:id,sku,markup},['action','variantId'],
  async(a,ctx)=>{
    if(ctx.expectedVersion===undefined)throw new Error('Konfirmasi perubahan varian diperlukan.');
    if(a.action==='link')await suppliers.link(a.variantId,ctx.expectedVersion,a.supplierId,a.sku,a.markup,ctx.expectedSupplierRevision);
    else if(a.action==='unlink')await suppliers.link(a.variantId,ctx.expectedVersion,null,null,null);
    else await suppliers.setMarkup(a.variantId,ctx.expectedVersion,a.markup);
    return {status:'berhasil',message:a.action==='unlink'?'Supplier dilepas. Varian ditandai kosong.':
      a.action==='link'?'Varian terhubung ke '+ctx.supplierName+' dengan untung '+money(a.markup)+' per unit.':
      'Untung diperbarui menjadi '+money(a.markup)+' per unit.'};
  },async a=>{
    const variant=await findVariant(a.variantId);
    if(a.action!=='link' && !variant.supplier_id)throw new Error('Varian ini belum terhubung ke supplier.');
    if(a.action!=='unlink' && (!Number.isSafeInteger(a.markup) || a.markup<0 || a.markup>markup.maximum)){
      throw new Error('Isi untung per unit dalam rupiah.');
    }
    const expectedVersion=variant.version;
    if(a.action==='unlink')return {expectedVersion,text:'Lepas supplier dari '+variant.label+'? Varian akan ditandai kosong.'};
    if(a.action==='markup')return {expectedVersion,text:'Ubah untung per unit '+variant.label+' menjadi '+money(a.markup)+'?'};
    if(variant.delivery_mode!=='manual')throw new Error('Varian masih memakai stok otomatis lokal. Ubah cara penyerahan melalui menu admin terlebih dahulu.');
    if(!a.sku)throw new Error('Pilih barang dari katalog supplier.');
    const supplier=await findSupplier(a.supplierId);
    const items=(await suppliers.catalogOptions(supplier.id)).filter(item=>item.sku===a.sku);
    if(items.length!==1 || items[0].cost==null)throw new Error('Barang supplier tidak ditemukan secara unik atau modalnya belum tersedia.');
    const [item]=items;
    return {expectedVersion,expectedSupplierRevision:supplier.revision,supplierName:supplier.name,
      text:'Hubungkan '+variant.label+' ke '+supplier.name+' · '+item.name+'?\nModal saat ini '+money(item.cost)+' · Untung per unit '+money(a.markup)+'.'};
  });

  add('manage_supplier',({action})=>action==='delete'?'Sedang memproses penghapusan supplier…':'Sedang memproses perubahan nama supplier…',
    'Ubah nama supplier aktif (rename) atau hapus supplier (delete) berdasarkan supplierId dari list_suppliers. Hanya supplier tanpa tautan varian dan tanpa riwayat pesanan yang bisa dihapus. Gunakan draft_supplier untuk mengubah konfigurasi API.',
    {action:choices('rename','delete'),supplierId:id,name:{...id,maxLength:60}},['action','supplierId'],
    async(a,ctx)=>{
      if(ctx.expectedSupplierRevision===undefined)throw new Error('Konfirmasi perubahan supplier diperlukan.');
      if(a.action==='delete'){
        await suppliers.remove(a.supplierId,ctx.expectedSupplierRevision);
        return {status:'berhasil',message:'Supplier '+ctx.supplierName+' dihapus.'};
      }
      const current=await findSupplier(a.supplierId);
      if(current.revision!==ctx.expectedSupplierRevision)throw new Error('Profil supplier berubah. Periksa ulang sebelum mengganti nama.');
      const name=a.name.trim();
      await suppliers.save(current.id,JSON.stringify({...suppliers.decode(current),name}),ctx.expectedSupplierRevision);
      return {status:'berhasil',message:'Nama supplier diperbarui menjadi '+name+'.'};
    },async a=>{
      const current=await findSupplier(a.supplierId);
      const expectedSupplierRevision=current.revision;
      if(a.action==='delete')return {expectedSupplierRevision,supplierName:current.name,text:'Hapus supplier '+current.name+' secara permanen?'};
      const name=a.name?.trim();
      if(!name || name.length>60)throw new Error('Isi nama baru supplier, maksimal 60 karakter.');
      return {expectedSupplierRevision,text:'Ubah nama supplier '+current.name+' menjadi '+name+'?'};
    });
}
