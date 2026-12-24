import { catalogIcon, normalizeCatalogIcon } from './catalog-icon.js';
import { addSupplierTools } from './admin/agent-supplier-tools.js';
import { addWebTools } from './admin/agent-web-tools.js';
import { createHash } from 'node:crypto';
import { createTool } from 'react-agent-js';
import { hasSupplierMarkup, supplierPrices, listedPrice } from './catalog-prices.js';
import { aiReadToolLabels } from './ai-markdown.js';
import { orderActions, executeOrderAction, notifyOrderAction, requiresReason } from './admin/actions.js';
import { parseStock, encryptStock, decryptStock } from './inventory.js';
import { buyerContact } from './contact.js';
import { readStockFile } from './media.js';
import { date, money } from './admin/render.js';

const string = {type:'string',minLength:1,maxLength:2000};
const id = {type:'string',minLength:1,maxLength:120};
const number = {type:'integer',minimum:1,maximum:9999999999};
const choices = (...values) => ({type:'string',enum:values});
const requireValue = (value, message) => { if (!value) throw new Error(message); return value; };
const photoRef = {
  ...choices('attachment','reply'),
  description:'Pilih attachment untuk foto pada pesan saat ini atau reply untuk foto dari pesan yang dibalas.'
};
const dates = {
  from:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$',description:'Tanggal awal WIB, YYYY-MM-DD.'},
  to:{type:'string',pattern:'^[0-9]{4}-[0-9]{2}-[0-9]{2}$',description:'Tanggal akhir WIB, inklusif. Jika hanya satu tanggal diisi, pakai satu hari itu.'}
};
const orderView = ({id,product,variant,quantity,total,status,version,proof_relay,delivery_mode,refund_accepted,created_at,updated_at,giveaway_id}) =>
  ({id,product,variant,quantity,total,status,version,proof_relay,delivery_mode,refund_accepted,
    ...(giveaway_id ? {jenis:'giveaway'} : {}),
    dibuat_wib:date(created_at),diperbarui_wib:date(updated_at)});
const stockView = ({id,state,version,variant_id}) => ({id,state,version,variant_id});

const variantPriceView=(variant,quotes)=>{
  const price=listedPrice(variant,quotes);
  return {...variant,price,harga_tampil:price===null?'Harga belum tersedia':money(price)};
};

export function adminAiTools({admin, config, transport, client, runtime, assistant}) {
  const {api,local,testimonials,promotions,socialLinks} = admin;
  const defs = new Map();
  const add = (name, label, description, properties, required, execute, confirm, flags) =>
    defs.set(name,{label,description,properties,required,execute,confirm,...flags});
  const variant = async variantId => requireValue((await api.catalog()).variants.find(v=>v.id===variantId),'Varian tidak ditemukan.');
  const category = async categoryId => requireValue((await api.catalog()).categories.find(c=>c.id===categoryId),'Katalog tidak ditemukan.');
  const version = (actual, expected) => { if(actual!==expected) throw new Error('Data berubah. Periksa ulang sebelum menjalankan tindakan.'); };
  const selectPhoto = (ctx, ref) => {
    const selected = photoRef.enum.includes(ref) ? ctx.photos?.[ref] : undefined;
    return requireValue(selected,'Pilih foto yang dilampirkan pada pesan ini atau balas pesan foto.');
  };
  const imageKey = categoryId => 'catalog-image:'+categoryId;
  const imageVersion = picture => picture ? createHash('sha256').update(picture).digest('hex') : null;
  const sendNotice = key => (jid,text,context) => transport.text(jid,text,key+':notice',context);

  add('ringkasan_toko','Sedang memuat ringkasan toko…','Lihat ringkasan pesanan admin.',{},[],()=>api.adminSummary());
  add('cek_omzet','Sedang menghitung omzet…','Hitung total pembayaran yang disetujui dan refund yang selesai berdasarkan waktu pencatatannya di WIB. Untuk satu hari, isi from saja.',
    dates,['from'],range=>api.adminRevenue(range));
  add('cari_pesanan','Sedang mengecek pesanan…','Cari maksimal 20 pesanan berdasarkan tanggal order dibuat (WIB), status, ID atau produk. Offset untuk halaman selanjutnya.',
    {status:choices('all','review','processing','cancellation','refund','completed','cancelled','refunded','awaiting_payment','awaiting_proof'),query:id,offset:{type:'integer',minimum:0},...dates},[],
    async ({status='all',query='',offset=0,...range})=>{
      const result=await api.adminOrders(status,range);
      const rows=result.items.filter(o=>[o.id,o.product,o.variant].join(' ').toLowerCase().includes(query.toLowerCase()));
      return {total:rows.length,orders:rows.slice(offset,offset+20).map(orderView)};
    });
  add('detail_pesanan','Sedang membuka detail pesanan…','Lihat detail, status bukti, dan tindakan sah.',{orderId:id},['orderId'],async ({orderId})=>{
    const order=await api.order(orderId);
    return {...orderView(order),actions:orderActions(order).map(a=>a.id)};
  });
  add('kontak_pembeli','Sedang mencari kontak pembeli…','Buat tautan kontak untuk admin.',{orderId:id},['orderId'],
    async ({orderId},ctx)=>{await ctx.privateText(buyerContact(await api.order(orderId)));return {message:'Tautan dikirim langsung ke admin.'};});
  const orderLabels={approve:'Setujui pembayaran',reject_proof:'Minta bukti ulang',cancel:'Batalkan pesanan',complete:'Selesaikan pesanan',clear_cancel:'Lanjutkan pesanan',refund:'Tawarkan refund',refund_complete:'Tandai refund dikembalikan'};
  async function checkedOrder({orderId,action,expectedVersion,reason}) {
    const order=await api.order(orderId);
    version(order.version,expectedVersion);
    if(!orderActions(order).some(a=>a.id===action))throw new Error('Tindakan tidak tersedia untuk status pesanan ini.');
    if(requiresReason(action) && !reason?.trim())throw new Error('Alasan wajib diisi.');
    return order;
  }
  add('tindak_pesanan',a=>({approve:'Sedang menyetujui pembayaran…',reject_proof:'Sedang meminta bukti ulang…',refund:'Sedang menawarkan refund…',refund_complete:'Sedang mencatat pengembalian dana…',cancel:'Sedang membatalkan pesanan…',complete:'Sedang menyelesaikan pesanan…',clear_cancel:'Sedang melanjutkan pesanan…'})[a.action] || 'Sedang memperbarui pesanan…',
    'Tindakan pesanan. Ambil versi dari detail terbaru. Untuk approve, admin harus memeriksa uang masuk sendiri.',
    {orderId:id,action:choices(...Object.keys(orderLabels)),expectedVersion:{type:'integer',minimum:0},reason:string},
    ['orderId','action','expectedVersion'],async (args,ctx)=>{
      const order=await checkedOrder(args);
      const currentTestimonial=testimonials.settings();
      if(args.action==='complete' && (ctx.testimonialChannel!==currentTestimonial.channelId || ctx.testimonialEnabled!==currentTestimonial.enabled)) throw new Error('Pengaturan autotesti berubah. Minta konfirmasi baru.');
      const pending={action:args.action,reason:args.reason,key:ctx.key,version:args.expectedVersion};
      const updated=await executeOrderAction(api,order,pending,transport.autoPayment);
      let notificationQueued=true;
      try {await notifyOrderAction(updated,pending,sendNotice(ctx.key),Boolean(transport.support));}
      catch {notificationQueued=false;}
      const testimonial=args.action==='complete' ? await testimonials.post(updated) : null;
      return {...orderView(updated),notificationQueued,testimonial};
    },async args=>{
      const o=await checkedOrder(args);
      const settings=testimonials.settings();
      const text=orderLabels[args.action]+' '+o.id+'\n'+o.product+' · '+o.variant+'\nTotal '+money(o.total)+
        (args.reason ? '\nAlasan: '+args.reason : '')+
        (args.action==='approve' ? '\nPastikan uang sudah masuk.'+(o.delivery_mode==='auto'?' Barang akan dikirim otomatis.':'') : '')+
        (args.action==='complete' && settings.enabled ? '\nAutotesti akan mencoba posting ke Channel Utama.' : '');
      return {text,testimonialEnabled:settings.enabled,testimonialChannel:settings.channelId};
    });
  add('lihat_katalog',aiReadToolLabels.lihat_katalog,'Baca katalog, grup, dan varian berdasarkan nama. Gunakan groupId untuk katalog dalam grup. Offset membuka hasil varian berikutnya.',
    {query:id,groupId:number,offset:{type:'integer',minimum:0}},[],async ({query='',groupId,offset=0})=>{
      const c=await api.catalog(), needle=query.toLowerCase();
      const groups=c.groups || [];
      const groupNames=new Map(groups.map(group=>[group.id,group.name]));
      const categories=c.categories.filter(row=>groupId===undefined || row.group_id===groupId)
        .map(category=>({...category,icon:local.authGet('catalog-icon:'+category.id) || null,groupName:groupNames.get(category.group_id) ?? null}));
      const byId=new Map(categories.map(category=>[category.id,category]));
      const rows=c.variants.filter(v=>{
        const category=byId.get(v.category_id);
        return category && [v.name,category.name,category.groupName].join(' ').toLowerCase().includes(needle);
      });
      const categoryIds=new Set(rows.map(row=>row.category_id));
      const page=rows.slice(offset,offset+30);
      const prices=await supplierPrices(api,page);
      return {groups:groups.filter(group=>group.id===groupId || (groupId===undefined && group.name.toLowerCase().includes(needle))).slice(0,40),
        categories:categories.filter(x=>[x.name,x.groupName].join(' ').toLowerCase().includes(needle) || categoryIds.has(x.id)).slice(0,40),
        total:rows.length,variants:page.map(v=>variantPriceView(v,prices))};
    });
add('atur_ikon_katalog','Sedang mengatur ikon katalog…',
    'Atur ikon (set) atau kembali ke banner default (reset). Cari categoryId dengan lihat_katalog. Cari nama ikon di https://dashboardicons.com/ melalui browser. Isi icon dengan nama file PNG tanpa ekstensi, contoh openai atau google-gemini. Ikon divalidasi sebelum disimpan. Terima link halaman dashboardicons.com/icons/nama dan semua koleksi eksternal dashboardicons.com/icons/external/provider/nama. Utamakan link lengkap dari situs untuk koleksi eksternal.',
    {action:choices('set','reset'),categoryId:number,icon:{type:'string',minLength:1,maxLength:240}},['action','categoryId'],
    async(a,ctx)=>{
      if(ctx.expectedVersion===undefined)throw new Error('Konfirmasi pengaturan ikon diperlukan.');
      const current=await category(a.categoryId),key='catalog-icon:'+current.id;
      version(current.version,ctx.expectedVersion);
      version(local.authGet(key) || null,ctx.expectedIcon);
      const icon=a.action==='set'?normalizeCatalogIcon(a.icon):null;
      if(icon)await catalogIcon(icon);
      version((await category(a.categoryId)).version,ctx.expectedVersion);
      version(local.authGet(key) || null,ctx.expectedIcon);
      local.authSet(key,icon);
      return {categoryId:current.id,name:current.name,icon,banner:icon?'Ikon katalog':'Banner default'};
    },async a=>{
      const current=await category(a.categoryId);
      if(a.action==='set')normalizeCatalogIcon(a.icon);
      return {text:a.action==='reset'?'Gunakan banner default untuk '+current.name+'?':'Atur ikon '+current.name+' menjadi '+a.icon+'?',
        expectedVersion:current.version,expectedIcon:local.authGet('catalog-icon:'+current.id) || null};
    });

  add('kelola_katalog','Sedang memperbarui katalog…','Tambah (add), ubah nama (rename), hapus (delete), atur foto (image), hapus foto (delete_image), pindahkan ke grup (group), atau lepas grup (ungroup). Cari ID dengan lihat_katalog. Untuk group wajib isi groupId. Saat menambah katalog, groupId opsional. Isi photoRef untuk foto.',{action:choices('add','rename','delete','image','delete_image','group','ungroup'),categoryId:number,groupId:number,name:{...string,maxLength:80},photoRef},['action'],
    async (a,ctx)=>{
      const name=a.name?.normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleUpperCase('id-ID');
      const picture=a.action==='image' || a.action==='add' && a.photoRef ? selectPhoto(ctx,a.photoRef).buffer : null;
      const current=a.action==='add' ? await api.category({name:requireValue(name,'Isi nama katalog.'),key:ctx.key,groupId:a.groupId}) : await category(a.categoryId);
      if(ctx.expectedVersion!==undefined)version(current.version,ctx.expectedVersion);
      const key=imageKey(current.id);
      if(picture)local.authSet(key,picture.toString('base64'));
      if(a.action==='add' || a.action==='image')return {...current,hasImage:Boolean(local.authGet(key))};
      if(a.action==='delete_image'){
        version(imageVersion(local.authGet(key)),ctx.expectedImage);
        local.authSet(key,null);
        return {...current,hasImage:false};
      }
      if(a.action==='group' || a.action==='ungroup'){
        if(ctx.expectedVersion===undefined)throw new Error('Konfirmasi perpindahan katalog diperlukan.');
        return api.categoryAction(current.id,{mode:'group',expectedVersion:ctx.expectedVersion,
          groupId:a.action==='group'?requireValue(a.groupId,'Pilih grup katalog.'):null});
      }
      const result=await api.categoryAction(current.id,{mode:a.action,expectedVersion:current.version,name:a.action==='rename'?requireValue(name,'Isi nama katalog.'):undefined});
      if(a.action==='delete'){local.authSet(key,null);local.authSet('catalog-icon:'+current.id,null);}
      return result;
    },async a=>{
      if(!['delete','delete_image','group','ungroup'].includes(a.action))return;
      const current=await category(a.categoryId);
      if(a.action==='group' || a.action==='ungroup'){
        const group=a.action==='group' ? requireValue((await api.catalog()).groups?.find(row=>row.id===a.groupId),'Grup katalog tidak ditemukan.') : null;
        return {text:group?'Pindahkan katalog '+current.name+' ke grup '+group.name+'?':'Lepas '+current.name+' dari grup dan tampilkan di halaman utama?',
          expectedVersion:current.version};
      }
      if(a.action==='delete_image'){
        const expectedImage=requireValue(imageVersion(local.authGet(imageKey(current.id))),'Katalog belum punya foto.');
        return {text:'Hapus gambar katalog '+current.name+'?',expectedVersion:current.version,expectedImage};
      }
      return {text:'Hapus katalog '+current.name+' beserta variannya?',expectedVersion:current.version};
    });
  add('kelola_grup_katalog','Sedang memproses perubahan grup katalog…',
    'Tambah (add), ubah nama (rename), atau hapus (delete) grup katalog. Cari groupId dengan lihat_katalog. Penghapusan mengembalikan seluruh katalog grup ke halaman utama.',
    {action:choices('add','rename','delete'),groupId:number,name:{...string,maxLength:80}},['action'],
    async(a,ctx)=>{
      if(a.action==='add')return api.catalogGroup({name:requireValue(a.name,'Isi nama grup katalog.'),key:ctx.key});
      if(ctx.expectedVersion===undefined)throw new Error('Konfirmasi perubahan grup diperlukan.');
      return api.catalogGroupAction(a.groupId,{mode:a.action,name:a.name,expectedVersion:ctx.expectedVersion});
    },async a=>{
      if(a.action==='add')return;
      const group=requireValue((await api.catalog()).groups?.find(row=>row.id===a.groupId),'Grup katalog tidak ditemukan.');
      const name=a.action==='rename'?requireValue(a.name?.trim(),'Isi nama grup baru.'):null;
      return {text:name?'Ubah nama grup '+group.name+' menjadi '+name+'?':'Hapus grup '+group.name+'? Semua katalog di dalamnya kembali ke halaman utama.',expectedVersion:group.version};
    });
  add('kelola_varian',a=>({price:'Sedang memperbarui harga…',ready:a.ready?'Sedang menandai varian Ready…':'Sedang menandai varian Kosong…'})[a.action] || 'Sedang memperbarui varian…',
    'Kelola varian dengan ID dari katalog. Isi harga, nama, dan deskripsi saat menambah. Untuk varian supplier harga hasil perubahan adalah harga jual terkini; null berarti tidak tersedia. Baca lihat_katalog lagi jika ingin menampilkan harga varian lain. Untuk mengatur Pesan Penyerahan gunakan action delivery_template dan isi delivery_template; hanya untuk varian supplier. String kosong mengembalikan pesan bawaan. Pesan menjadi caption file .txt barang, terpisah dari deskripsi. Placeholder: {produk}, {varian}, {id_pesanan}. {item} opsional dan selalu berada di file .txt, bukan caption. Jangan mengubah deskripsi saat diminta mengubah Pesan Penyerahan.',
    {action:choices('add','price','name','terms','ready','delivery','delivery_template','delete'),variantId:id,categoryId:number,name:{...string,maxLength:120},terms:string,delivery_template:{...string,maxLength:2000},price:number,ready:{type:'boolean'},deliveryMode:choices('auto','manual')},['action'],
    async(a,ctx)=>{
      if(a.action==='add')return api.variant({mode:'add',id:'v-'+ctx.key.replace(/\W/g,'').slice(-24),categoryId:a.categoryId,name:requireValue(a.name,'Isi nama varian.'),price:requireValue(a.price,'Isi harga varian.'),terms:requireValue(a.terms,'Isi deskripsi varian.')});
      const v=await variant(a.variantId);
      if(ctx.expectedVersion!==undefined)version(v.version,ctx.expectedVersion);
      const result=await api.variant({id:v.id,mode:a.action,expectedVersion:v.version,price:a.price,value:a[a.action],ready:a.ready,deliveryMode:a.deliveryMode});
      if(!hasSupplierMarkup(result))return result;
      // Keep the mutation successful even if its follow-up quote is unavailable.
      const prices=await api.suppliers.previews([result]).catch(()=>new Map());
      return variantPriceView(result,prices);
    },async a=>{
      if(a.action==='delivery_template'){
        const v=await variant(a.variantId);
        if(!v.supplier_id)throw new Error('Pesan Penyerahan hanya untuk varian supplier.');
        return {text:'Atur Pesan Penyerahan '+v.name+' menjadi:\n'+(a.delivery_template || '(pesan bawaan)'),expectedVersion:v.version};
      }
      if(!['delete','delivery'].includes(a.action))return;
      const v=await variant(a.variantId);
      return {text:(a.action==='delete'?'Hapus varian ':'Ubah cara penyerahan menjadi '+a.deliveryMode+' untuk ')+v.name+'?',expectedVersion:v.version};
    });
  add('cek_stok',aiReadToolLabels.cek_stok,'Lihat stok dan ID setiap item yang tersedia. Gunakan itemId untuk melihat isi langsung di Telegram.',
    {variantId:id,itemId:id},[],async (a,ctx)=>{
      if(a.itemId){
        const item=await api.stockItem(a.itemId);
        await ctx.privateText(decryptStock(item.payload,config.dataKey));
        return {item:stockView(item),message:'Isi stok dikirim langsung ke admin.'};
      }
      const v=await variant(a.variantId);
      const {items}=await api.stock(v.id);
      return {variant:v.name,available:v.stock_available,reserved:v.stock_reserved,sold:v.stock_sold,items:items.slice(0,30).map(stockView)};
    });
  add('lihat_alokasi_pesanan','Sedang mengecek barang yang dialokasikan…','Lihat alokasi stok order otomatis. Isi stok dikirim langsung ke chat admin.',
    {orderId:id},['orderId'],async ({orderId},ctx)=>{
      const {items}=await api.orderStock(orderId);
      if(items.length)await ctx.privateText(items.map(item=>decryptStock(item.payload,config.dataKey)).join('\n\n---\n\n'));
      return {total:items.length,items:items.map(stockView)};
    });
  add('kelola_stok','Sedang memperbarui gudang…','Tambah atau edit dari lampiran .txt atau teks yang admin kirim sebelum perintah melalui /stokdata. Hapus item atau seluruh stok tersedia.',
    {action:choices('add','edit','delete','delete_all'),variantId:id,itemId:id,batch:{type:'boolean'}},['action'],async(a,ctx)=>{
      if(a.action==='delete_all')return api.changeStock('all',{mode:'delete_all',variantId:a.variantId,items:ctx.items});
      if(a.action==='delete')return api.changeStock(a.itemId,{mode:'delete',expectedVersion:ctx.expectedVersion});
      let content=ctx.stockText;
      if(ctx.document)content=await readStockFile({fileName:ctx.document.file_name,fileLength:ctx.document.file_size},async()=>[await client.download(ctx.document,262144)]);
      const rows=parseStock(requireValue(content,'Lampirkan file .txt atau simpan isian dengan /stokdata.'),a.action==='add' && Boolean(a.batch));
      const encrypted=rows.map(row=>encryptStock(row,config.dataKey));
      if(a.action==='add')return api.addStock({key:ctx.key,variantId:a.variantId,items:encrypted});
      const row=await api.stockItem(a.itemId);
      return api.changeStock(a.itemId,{mode:'edit',expectedVersion:row.version,payload:encrypted[0]});
    },async a=>{
      if(a.action==='delete_all'){
        const v=await variant(a.variantId);
        const {items}=await api.stock(v.id);
        if(!items.length)throw new Error('Tidak ada stok tersedia.');
        return {text:'Hapus '+items.length+' stok tersedia untuk '+v.name+'?',items:items.map(({id,version})=>({id,version}))};
      }
      if(a.action==='delete'){
        const item=await api.stockItem(a.itemId);
        if(item.state!=='available')throw new Error('Stok sudah dialokasikan.');
        return {text:'Hapus stok '+item.id+'?',expectedVersion:item.version};
      }
    });
  add('status_broadcast','Sedang mengecek antrean broadcast…','Lihat jumlah pelanggan dan antrean.',{},[],async()=>({customers:(await admin.recipients()).length,...local.broadcastSummary()}));
  add('siapkan_broadcast',ctx=>ctx.confirmed?'Sedang mengantrekan broadcast…':'Sedang menyiapkan pratinjau broadcast…','Siapkan broadcast teks atau foto dengan Rich Markdown/HTML Telegram: judul, penekanan, daftar, tautan, kutipan, kode, detail lipat atau tabel valid sesuai isi. Isi photoRef hanya jika admin ingin menyertakan foto.',
    {text:{type:'string',maxLength:2000},photoRef},[],async(a,ctx)=>{
      const selected=a.photoRef ? requireValue(ctx.broadcastPhoto,'Foto draft tidak tersedia. Siapkan ulang broadcast.') : null;
      const image=selected ? await client.download(selected,config.maxImageBytes) : null;
      local.queueBroadcast(ctx.key,ctx.recipients,a.text || '',image);
      return {queued:ctx.recipients.length};
    },async(a,ctx)=>{
      const broadcastPhoto=a.photoRef ? selectPhoto(ctx,a.photoRef).file : null;
      if(!a.text?.trim() && !broadcastPhoto)throw new Error('Isi teks broadcast atau pilih foto untuk disertakan.');
      const recipients=await admin.recipients();
      if(!recipients.length)throw new Error('Belum ada pelanggan.');
      const media=broadcastPhoto ? (a.photoRef==='attachment'?'\nFoto dari lampiran pesan permintaan.':'\nFoto dari pesan yang dibalas.') : '\nIsi broadcast berupa teks.';
      return {text:'Kirim broadcast ke '+recipients.length+' pelanggan?'+media+'\n\n'+(a.text || ''),recipients,broadcastPhoto};
    });
  add('siapkan_promosi',ctx=>ctx.confirmed?'Sedang mengantrekan promosi katalog…':'Sedang menyiapkan pratinjau promosi…','Siapkan promosi katalog dengan foto dari photoRef. Deskripsi mendukung seluruh Rich Markdown/HTML Telegram; tulis ringkas dan rapi, cantumkan syarat penting tanpa modal atau keuntungan internal. Pilih saluran, pelanggan, atau keduanya.',
    {categoryId:number,description:{type:'string',maxLength:500},destination:choices('channel','buyers','both'),photoRef},['categoryId','destination','photoRef'],
    async (a,ctx)=>{
      const settings=testimonials.settings();
      if(a.destination!=='buyers' && settings.channelId!==ctx.channelId)throw new Error('Channel Utama berubah. Siapkan ulang promosi.');
      const draft=promotions.get(ctx.promotionId,config.adminId);
      const result=await promotions.send(draft.id,config.adminId,a.destination,()=>ctx.recipients,draft.previewKey);
      if(result.changed)throw new Error('Katalog berubah. Siapkan ulang promosi.');
      return result;
    },async(a,ctx)=>{
      const selected=selectPhoto(ctx,a.photoRef);
      const settings=testimonials.settings(),channelId=settings.channelId;
      if(a.destination!=='buyers'){
        requireValue(channelId,'Pilih Channel Utama dahulu.');
        await testimonials.access(channelId);
      }
      const recipients=a.destination==='channel'?[]:await admin.recipients();
      if(a.destination==='buyers'&&!recipients.length)throw new Error('Belum ada pelanggan.');
      const imageBase64=selected.buffer.toString('base64');
      const draft=promotions.begin(a.categoryId,config.adminId);
      const content=await promotions.content({...draft,description:a.description||''});
      const fresh=promotions.save({...draft,...content,imageBase64,description:a.description||'',step:'preview',previewKey:draft.id});
      return {text:'Kirim promosi ke '+[a.destination!=='buyers'?'Channel Utama '+(settings.targets.find(t=>t.id===channelId)?.name || channelId):'',recipients.length?recipients.length+' pelanggan':''].filter(Boolean).join(' dan ')+'?\n\n'+fresh.caption,promotionId:draft.id,channelId,recipients};
    });
  add('hentikan_broadcast','Sedang menghentikan antrean broadcast…','Hentikan kiriman broadcast yang masih antre.',{},[],()=>({cancelled:local.cancelBroadcast()}),()=> 'Hentikan sisa antrean broadcast?');
  add('lihat_channel_grup',aiReadToolLabels.lihat_channel_grup,'Lihat daftar wajib ikut, Channel Utama dan status autotesti.',{},[],()=>testimonials.settings());
  add('kelola_channel_grup','Sedang memperbarui daftar wajib gabung…','Tambah channel/grup dari username, link publik atau ID negatif, atau hapus tujuan dari daftar.',
    {action:choices('add','remove'),target:id},['action','target'],async a=>{
      if(a.action==='add')await testimonials.addTarget(a.target,config.adminId);
      else testimonials.removeTarget(a.target);
      return testimonials.settings();
    },a=>'Ubah daftar wajib gabung: '+(a.action==='add'?'tambah ':'hapus ')+a.target+'?');
  add('atur_channel_utama','Sedang mengecek izin Channel Utama…','Pilih Channel Utama untuk promosi dan testimoni.',
    {channelId:id},['channelId'],async a=>{await testimonials.setMain(a.channelId);return testimonials.settings();},
    a=>'Atur '+a.channelId+' sebagai Channel Utama untuk testimoni dan promosi?');
  add('atur_autotesti','Sedang memperbarui autotesti…','Aktifkan atau nonaktifkan autotesti.',
    {enabled:{type:'boolean'}},['enabled'],async a=>{await testimonials.setEnabled(a.enabled);return {enabled:a.enabled};},
    a=>(a.enabled?'Aktifkan':'Nonaktifkan')+' autotesti?');
  add('posting_testimoni','Sedang mengirim testimoni…','Posting testimoni dari pesanan selesai.',
    {orderId:id},['orderId'],async(a,ctx)=>{
      if(testimonials.settings().channelId!==ctx.channelId)throw new Error('Channel Utama berubah. Minta konfirmasi baru.');
      return testimonials.post(await api.order(a.orderId));
    },async a=>{
      const o=await api.order(a.orderId), settings=testimonials.settings();
      if(o.status!=='completed'||!settings.enabled||!settings.channelId)throw new Error('Testimoni perlu order Selesai dan autotesti aktif.');
      return {text:'Posting testimoni '+o.id+' ke Channel Utama?',channelId:settings.channelId};
    });
  add('lihat_link_toko',aiReadToolLabels.lihat_link_toko,'Lihat Grup & Sosmed di bawah katalog.',{},[],()=>socialLinks.list());
  add('kelola_link_toko','Sedang memperbarui link toko…','Tambah, ubah, atau hapus link di bawah katalog.',
    {action:choices('add','edit','delete'),linkId:id,title:{...string,maxLength:80},url:{...string,maxLength:512}},['action'],(a,ctx)=>{
      if(a.action==='add')return socialLinks.save({title:a.title,url:a.url});
      const existing=requireValue(socialLinks.list().find(x=>x.id===a.linkId),'Link tidak ditemukan.');
      if(a.action==='delete'){socialLinks.remove(existing.id,ctx.expectedVersion);return {deleted:true};}
      return socialLinks.save({...existing,title:a.title ?? existing.title,url:a.url ?? existing.url});
    },a=>{
      if(a.action!=='delete')return;
      const row=requireValue(socialLinks.list().find(x=>x.id===a.linkId),'Link tidak ditemukan.');
      return {text:'Hapus link '+row.title+'?',expectedVersion:row.version};
    });
  add('status_bot',aiReadToolLabels.status_bot,'Cek Telegram, D1, dan jumlah antrean.',{},[],async()=>({...runtime(),d1:Boolean(await api.health()),...local.outboxSummary()}));
  add('lihat_pengiriman_meragukan','Sedang memeriksa pengiriman…','Tampilkan pengiriman meragukan yang tersedia.',{},[],()=>local.uncertain().slice(0,30).map(({id,created})=>({id,created})));
  add('ulang_pengiriman','Sedang mengantrekan pengiriman ulang…','Ulang pengiriman meragukan bila aturan bot mengizinkan.',{jobId:id},['jobId'],
    a=>({queued:Boolean(local.retry(a.jobId))}),a=>{
      requireValue(local.uncertainById(a.jobId),'Pengiriman tidak lagi berada di daftar.');
      return 'Antrekan ulang '+a.jobId+'? Pesan sebelumnya mungkin sudah sampai.';
    });
  addSupplierTools(add,{api});
  addWebTools(add,{admin,config,transport,client,assistant});
  return {
    definitions:defs,
    tools: run => [...defs].map(([name,def])=>{
      const itemSchema={type:'object',properties:def.properties,required:def.required,additionalProperties:false};
      return createTool({
        name,description:def.description+(def.single?'':' Untuk beberapa target, kirim hanya items berisi 1–20 argumen tool ini.'),
        inputSchema:def.single ? itemSchema : {type:'object',properties:{...def.properties,items:{type:'array',items:itemSchema,minItems:1,maxItems:20}},additionalProperties:false},
        execute:(args,{callId})=>{
          if(args.items ? Object.keys(args).length!==1 : def.required.some(key=>!Object.hasOwn(args,key))){
            return {status:'gagal',message:'Isi seluruh argumen wajib atau kirim items tanpa argumen tunggal.'};
          }
          return run(name,def,args,callId);
        },
      });
    })
  };
}
