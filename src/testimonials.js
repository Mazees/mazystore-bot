import { renderMessage } from './ui.js';
import { date, money } from './admin/render.js';
import { readFile } from 'node:fs/promises';
const SETTINGS_KEY='settings:autotesti:telegram';
export class Testimonials {
  constructor(store,transport){this.store=store;this.transport=transport;}
  settings({persistMigration = true} = {}) {
    const saved = this.store.authGet(SETTINGS_KEY);
    if (!saved) return {targets:[],channelId:null,enabled:false};
    if (Array.isArray(saved.targets)) return saved;
    const channelId = saved.channelId ? String(saved.channelId) : null;
    const targets = channelId ? [{id:channelId,type:'channel',name:saved.name || 'Channel Telegram',link:saved.link || ''}] : [];
    const migrated = {targets,channelId,enabled:Boolean(channelId && saved.enabled)};
    if (persistMigration) this.store.authSet(SETTINGS_KEY,migrated);
    return migrated;
  }
  async inspect(key) {
    const client = this.transport.client;
    if (!client?.me) throw new Error('Telegram belum terhubung.');
    const chat = await client.call('getChat',{chat_id:key});
    if (!['channel','group','supergroup'].includes(chat.type)) throw new Error('Pilih channel atau grup Telegram.');
    let member;
    try { member = await client.call('getChatMember',{chat_id:chat.id,user_id:client.me.id}); }
    catch (error) { throw Object.assign(new Error('Izin admin bot belum dapat diperiksa.'),{accessDenied:error.status===403}); }
    if (!['administrator','creator'].includes(member?.status)) {
      throw Object.assign(new Error('Jadikan bot admin di channel atau grup ini terlebih dahulu.'),{accessDenied:true});
    }
    return {chat,member};
  }
  requirePostingAccess(chat,member) {
    if (chat.type !== 'channel') throw new Error('Channel Utama harus berupa channel Telegram.');
    if (member.status === 'administrator' && member.can_post_messages !== true) {
      throw Object.assign(new Error('Beri bot izin posting di Channel Utama.'),{accessDenied:true});
    }
  }
  async access(key) {
    const {chat,member} = await this.inspect(key);
    this.requirePostingAccess(chat,member);
    return chat;
  }
  async addTarget(input, adminId, {main=false}={}) {
    const value = input.trim();
    const publicLink = value.match(/^(?:https:\/\/)?t\.me\/([A-Za-z][A-Za-z0-9_]{3,31})\/?$/i);
    const key = publicLink ? '@'+publicLink[1] : value;
    if (!/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(key) && !/^-[1-9]\d*$/.test(key)) {
      throw new Error('Kirim @username, link publik t.me, atau ID chat negatif untuk tujuan privat.');
    }
    const {chat,member} = await this.inspect(key);
    if(main)this.requirePostingAccess(chat,member);
    const id = String(chat.id);
    const current=this.settings();
    if(current.targets.some(target=>target.id===id && target.link)){
      if(!main)throw new Error('Channel atau grup ini sudah ada dalam daftar.');
      this.store.authSet(SETTINGS_KEY,{...current,channelId:id});
      return;
    }
    try {
      const checked = await this.transport.client.call('getChatMember',{chat_id:id,user_id:Number(adminId.slice(3))});
      if (!['creator','administrator','member','restricted','left','kicked'].includes(checked?.status)) throw new Error('Unknown membership');
    } catch { throw new Error('Bot belum bisa memeriksa status anggota. Periksa izin admin bot.'); }
    let link = chat.username ? 'https://t.me/'+chat.username : chat.invite_link;
    if (!link) {
      try { link = (await this.transport.client.call('createChatInviteLink',{chat_id:id,name:'Mazy Store Join'})).invite_link; }
      catch { throw new Error('Beri bot izin mengundang pengguna untuk membuat link gabung.'); }
    }
    if (!link) throw new Error('Link gabung belum tersedia.');
    const settings = this.settings();
    if (!main && settings.targets.some(target=>target.id===id && target.link)) throw new Error('Channel atau grup ini sudah ada dalam daftar.');
    const target = {id,type:chat.type,name:chat.title || id,link};
    const targets = settings.targets.some(item=>item.id===id)
      ? settings.targets.map(item=>item.id===id ? target : item)
      : [...settings.targets,target];
    this.store.authSet(SETTINGS_KEY,{...settings,targets,channelId:main?id:settings.channelId});
  }
  async setMain(id) {
    if (!this.settings().targets.some(target=>target.id===id && target.type==='channel')) throw new Error('Pilih channel dari daftar wajib gabung.');
    await this.access(id);
    const settings = this.settings();
    if (!settings.targets.some(target=>target.id===id && target.type==='channel')) throw new Error('Channel sudah dihapus dari daftar.');
    this.store.authSet(SETTINGS_KEY,{...settings,channelId:id});
  }
  removeTarget(id) {
    const settings = this.settings();
    const reset = settings.channelId===id ? {channelId:null,enabled:false} : {};
    this.store.authSet(SETTINGS_KEY,{...settings,...reset,targets:settings.targets.filter(target=>target.id!==id)});
  }
  async setEnabled(enabled) {
    const settings = this.settings();
    if (enabled) {
      if (!settings.channelId) throw new Error('Pilih Channel Utama terlebih dahulu.');
      await this.access(settings.channelId);
    }
    const current = this.settings();
    if (enabled && current.channelId!==settings.channelId) throw new Error('Channel Utama berubah. Coba lagi.');
    this.store.authSet(SETTINGS_KEY,{...current,enabled});
  }
  async post(order) {
    let settings,sending=false;
    try{
      if(order.giveaway_id)return{status:'disabled',message:'Pesanan Giveaway tidak diposting sebagai testimoni penjualan.'};
      if(order.status!=='completed'||!order.buyer.startsWith('tg:'))return{status:'failed',message:'Testimoni hanya untuk pesanan Telegram yang Selesai.'};
      settings=this.settings();
      if(!settings.enabled)return{status:'disabled',message:'Autotesti Nonaktif. Aktifkan melalui /admin.'};
      await this.access(settings.channelId);
      const id=order.buyer.slice(3),masked=id.length>4?id.slice(0,2)+'*'.repeat(id.length-4)+id.slice(-2):'Disamarkan';
      const text=renderMessage('MAZY STORE | TESTIMONI',[`ID: ${order.id}\nBuyer: TG-${masked}\nProduk: ${order.product}\nVarian: ${order.variant}\nJumlah: ${order.quantity}\nTotal: ${money(order.total)}\nStatus: Selesai\nWaktu selesai: ${date(order.updated_at)} WIB`]);
      const image=await readFile(new URL('../assets/testimoni.png',import.meta.url));sending=true;
      const sent=await this.transport.send(settings.channelId,{image,caption:text,assetKey:'testimoni'});
      return{status:'sent',message:'Posting terkirim ke '+(settings.targets.find(target=>target.id===settings.channelId)?.name || 'Channel Utama')+'.\nID posting: '+sent.id};
    }catch(error){
      if(error.accessDenied && settings){const current=this.settings();if(current.channelId===settings.channelId)this.store.authSet(SETTINGS_KEY,{...current,enabled:false});return{status:'failed',message:'Izin posting dicabut. Autotesti dinonaktifkan.'};}
      return sending && !error.notSent?{status:'uncertain',message:'Posting mungkin sudah masuk. Periksa channel sebelum mengulang /post. Tidak ada retry otomatis.'}:{status:'failed',message:'Testimoni gagal. Periksa koneksi, gambar, dan izin admin channel. Status order tetap Selesai.'};
    }
  }
}
