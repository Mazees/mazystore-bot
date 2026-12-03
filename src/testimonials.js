import { renderMessage } from './ui.js';
import { date, money } from './admin/render.js';
import { readFile } from 'node:fs/promises';
const SETTINGS_KEY='settings:autotesti:telegram';
export class Testimonials {
  constructor(store,transport){this.store=store;this.transport=transport;}
  settings(){return this.store.authGet(SETTINGS_KEY)||{enabled:false};}
  async access(key) {
    const client=this.transport.client;
    if(!client?.me)throw new Error('Telegram belum terhubung.');
    const chat=await client.call('getChat',{chat_id:key});
    if(chat.type!=='channel')throw new Error('Tujuan harus channel Telegram.');
    let member;
    try{member=await client.call('getChatMember',{chat_id:chat.id,user_id:client.me.id});}
    catch(error){throw Object.assign(new Error('Izin channel belum dapat diperiksa.'),{accessDenied:error.status===403});}
    if(!['administrator','creator','member','restricted','left','kicked'].includes(member.status) || member.status==='administrator' && typeof member.can_post_messages!=='boolean')throw new Error('Izin posting channel belum dapat dipastikan.');
    if(!['administrator','creator'].includes(member.status) || member.status==='administrator' && !member.can_post_messages)throw Object.assign(new Error('Bot harus menjadi admin channel dengan izin mengirim posting.'),{accessDenied:true});
    return{id:String(chat.id),name:chat.title || 'Channel Telegram',link:chat.username?'https://t.me/'+chat.username:chat.invite_link || ''};
  }
  async setChannel(input) {
    let key=input.trim();
    if(/^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{4,31}\/?$/.test(key))key='@'+new URL(key).pathname.replaceAll('/','');
    if(!/^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(key) && !/^-100\d+$/.test(key))throw new Error('Kirim @username, https://t.me/username, atau ID channel privat -100...');
    const channel=await this.access(key);
    if (!channel.link) {
      try { channel.link = (await this.transport.client.call('createChatInviteLink',{chat_id:channel.id,name:'Mazy Store Join'})).invite_link; }
      catch { throw new Error('Channel privat memerlukan link undangan. Beri bot izin mengundang pengguna, lalu atur ulang channel.'); }
      if (!channel.link) throw new Error('Link undangan channel belum dapat dipastikan. Pengaturan tidak diubah.');
    }
    const settings={...channel,channelId:channel.id,enabled:this.settings().enabled};
    this.store.authSet(SETTINGS_KEY,settings);return settings;
  }
  async setEnabled(enabled) {
    const settings=this.settings();
    if(enabled){if(!settings.channelId)throw new Error('Atur channel terlebih dahulu.');await this.access(settings.channelId);}
    this.store.authSet(SETTINGS_KEY,{...settings,enabled});
  }
  async post(order) {
    let settings,sending=false;
    try{
      if(order.status!=='completed'||!order.buyer.startsWith('tg:'))return{status:'failed',message:'Testimoni hanya untuk pesanan Telegram yang Selesai.'};
      settings=this.settings();
      if(!settings.enabled)return{status:'disabled',message:'Autotesti Nonaktif. Aktifkan melalui /admin.'};
      await this.access(settings.channelId);
      const id=order.buyer.slice(3),masked=id.length>4?id.slice(0,2)+'*'.repeat(id.length-4)+id.slice(-2):'Disamarkan';
      const text=renderMessage('MAZY STORE | TESTIMONI',[`ID: ${order.id}\nBuyer: TG-${masked}\nProduk: ${order.product}\nVarian: ${order.variant}\nJumlah: ${order.quantity}\nTotal: ${money(order.total)}\nStatus: Selesai\nWaktu selesai: ${date(order.updated_at)} WIB`]);
      const image=await readFile(new URL('../assets/testimoni.png',import.meta.url));sending=true;
      const sent=await this.transport.send(settings.channelId,{image,caption:text,assetKey:'testimoni'});
      return{status:'sent',message:'Posting terkirim ke '+settings.name+'.\nID posting: '+sent.id};
    }catch(error){
      if(error.accessDenied && settings){this.store.authSet(SETTINGS_KEY,{...settings,enabled:false});return{status:'failed',message:'Izin posting dicabut. Autotesti dinonaktifkan.'};}
      return sending && !error.notSent?{status:'uncertain',message:'Posting mungkin sudah masuk. Periksa channel sebelum mengulang /post. Tidak ada retry otomatis.'}:{status:'failed',message:'Testimoni gagal. Periksa koneksi, gambar, dan izin admin channel. Status order tetap Selesai.'};
    }
  }
}
