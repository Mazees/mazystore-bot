import { randomUUID, createHash } from 'node:crypto';
import { supplierPrices, listedPrice, listedStock } from './catalog-prices.js';
import { money } from './admin/render.js';
import { Testimonials } from './testimonials.js';

const clean = value => String(value).replace(/[*~]/g, '').trim();
export class Promotions {
  constructor(api, local, transport) { Object.assign(this,{api,local,transport}); }
  get(id, owner) {
    const draft = this.local.authGet('promotion:' + id);
    if (!draft || draft.owner !== owner || draft.cancelled) throw new Error('Draft tidak tersedia. Buka Promosikan katalog kembali.');
    return draft;
  }
  save(draft) { this.local.authSet('promotion:' + draft.id,draft); return draft; }
  begin(categoryId, owner) { return this.save({id:randomUUID(),categoryId,owner,description:'',step:'image',sent:false}); }
  cancel(id, owner) { if (id) { const draft=this.get(id,owner); if (!draft.sent) this.save({...draft,cancelled:true}); } }
  async content(draft) {
    const catalog = await this.api.catalog(), category = catalog.categories.find(c=>c.id===draft.categoryId);
    if (!category) throw new Error('Katalog sudah dihapus. Pilih katalog lain.');
    const rowsForCategory=catalog.variants.filter(v=>v.category_id===category.id && !v.archived);
    const previews=await supplierPrices(this.api,rowsForCategory);
    const variants=rowsForCategory.map(v=>({id:v.id,name:v.name,price:listedPrice(v,previews),stock:listedStock(v,previews)}))
      .filter(v=>v.stock>0).sort((a,b)=>a.price-b.price || a.name.localeCompare(b.name,'id',{sensitivity:'base'}) || String(a.id).localeCompare(String(b.id)));
    if (!variants.length) throw new Error('Tidak ada varian tersedia untuk dipromosikan.');
    const username = this.transport.client?.me?.username;
    if (!username) throw new Error('Username bot belum tersedia. Coba lagi setelah bot terhubung.');
    const markup={inline_keyboard:[[{text:'ORDER SEKARANG',url:'https://t.me/' + username + '?start=katalog_' + category.id,style:'success'}]]};
    const header='*READY ALL VARIANT ' + clean(category.name).toUpperCase() + ' TERMURAH*\n────────────────────';
    const footer='────────────────────\n' + (draft.description ? clean(draft.description) + '\n\n' : '') + 'Order melalui @' + username;
    const rows=variants.map(v=>'*' + clean(v.name) + '*\n' + money(v.price));
    let caption='';
    for (let count=rows.length;count>=0;count--) {
      const remaining=rows.length-count;
      const candidate=[header,...rows.slice(0,count),remaining ? 'Lihat ' + remaining + ' varian lainnya di bot.' : '',footer].filter(Boolean).join('\n\n');
      if(candidate.length<=1024){caption=candidate;break;}
    }
    if(!caption)throw new Error('Deskripsi terlalu panjang untuk caption. Pendekkan deskripsi tambahan.');
    const snapshot=createHash('sha256').update(JSON.stringify({name:category.name,variants,username})).digest('hex');
    return {caption,markup,snapshot};
  }
  async preview(id, owner) {
    const draft=this.get(id,owner);
    if(draft.sent)throw new Error('Promosi ini sudah dikirim. Buat promosi baru untuk mengirim lagi.');
    if(!draft.image)throw new Error('Kirim gambar terlebih dahulu.');
    const content=await this.content(draft);
    const ready=this.save({...draft,...content,previewKey:randomUUID(),step:'preview'});
    await this.transport.send(owner,{image:ready.image,caption:ready.caption,markup:ready.markup});
    return ready;
  }
  async send(id, owner, destination, recipients, previewKey) {
    const draft=this.get(id,owner);
    if(draft.sent)return {sent:true,repeated:true};
    if(previewKey!==draft.previewKey)return {changed:true};
    if(draft.step!=='preview')throw new Error('Buka pratinjau terlebih dahulu.');
    if(!['channel','buyers','both'].includes(destination))throw new Error('Tujuan tidak valid.');
    const targets = destination==='channel' ? [] : await recipients();
    if(destination!=='buyers') {
      const channels=new Testimonials(this.local,this.transport),settings=channels.settings();
      if(!settings.channelId)throw new Error('Pilih Channel Utama melalui Pengaturan → Channel Wajib Gabung terlebih dahulu.');
      await channels.access(settings.channelId);
      targets.unshift(settings.channelId);
    }
    if(!targets.length)throw new Error('Belum ada pelanggan yang dapat menerima promosi.');
    const fresh=await this.content(draft);
    if(fresh.snapshot!==draft.snapshot || fresh.caption!==draft.caption)return {changed:true};
    const {imageBase64,...receipt}=draft;
    const image=imageBase64 ? Buffer.from(imageBase64,'base64') : draft.image;
    this.local.queueBroadcast('promotion:' + id,[...new Set(targets)],draft.caption,image,{markup:draft.markup,receipt:{key:'promotion:' + id,value:{...receipt,sent:true,destination}}});
    return {sent:true,count:targets.length};
  }
}
