import { catalogIcon } from '../catalog-icon.js';
import { catalogEntries } from '../catalog-groups.js';
import { supplierProposalKey, validateSupplierDraft } from './supplier-ai-docs.js';
import { Promotions } from '../promotions.js';
import { SocialLinks } from '../social-links.js';
import { literal, telegramId } from '../telegram.js';
import { parseStock, encryptStock, decryptStock, availability } from '../inventory.js';
import { randomUUID } from 'node:crypto';
import { screen, orderDetails, variantDetails, money, phone, date, statusLabels, orderStatus } from './render.js';
import { orderActions, orderMenuActions, actionLabels, requiresReason, executeOrderAction, notifyOrderAction } from './actions.js';
import { buyerContact } from '../contact.js';
import { renderMessage } from '../ui.js';
import { Testimonials } from '../testimonials.js';
import { aiSettingsFields } from '../admin-ai.js';
import { hasSupplierMarkup, supplierPrices, listedPrice, listedStock, catalogTableRow } from '../catalog-prices.js';
import { SupplierWorkflow, supplierBlocks, supplierFields, supplierExampleProfile, supplierGuide, supplierJSON } from './supplier-workflow.js';
import { supplierFieldHelp, supplierHelpTopics } from './supplier-help.js';

const UI_VERSION = 11;
const adminSettings = [
  {type:'go',screen:'paymentSettings',label:'AutoGoPay'},
  {type:'go',screen:'testimonials',label:'Channel Wajib Gabung'},
  {type:'go',screen:'socialLinks',label:'Link Publik Toko'},
  {type:'go',screen:'ticketSettings',label:'Forum Bantuan Buyer'},
  {type:'go',screen:'system',label:'Status Bot & Pengiriman'},
];
const customerTools = [
  {type:'go',screen:'broadcast',label:'Broadcast'},
  {type:'go',screen:'giveaways',label:'Giveaway'},
];
const adminParent = screen => customerTools.some(option=>option.screen===screen) ? 'customers' :
  screen==='aiSettings' || adminSettings.some(option=>option.screen===screen) ? 'settings' : null;
const shortcuts = { '/setujui': 'approve', '/selesaikan': 'complete', '/selesai': 'complete', '/tolakbukti': 'reject_proof', '/batal': 'cancel', '/batalkan': 'cancel', '/refund': 'refund', '/refundselesai': 'refund_complete', '/lanjutkan': 'clear_cancel' };
const legacy = new Set(['/produk','/tambahvarian','/ubahvarian','/harga','/ready','/order','/setujui','/tolakbukti','/selesai','/batalkan','/refund','/refundselesai','/lanjutkan','/balas','/gagalkirim','/ulang','/batalsetup']);
const groupLabels = { all: 'Semua pesanan', review: 'Menunggu verifikasi', processing: 'Sedang diproses', supplier_attention: 'Perlu ditangani · Supplier', cancellation: 'Permintaan pembatalan', refund: 'Refund', ...statusLabels };
const locationKeys = ['screen','filter','categoryId','groupId','groupVersion','variantId','stockId','batch','orderId','draft','step','pending','version','categoryVersion','socialId','socialField','linkVersion','aiField','promotionId','giveawayId','deletion','supplierId','supplierRevision','supplierBlock','supplierField','supplierSku','supplierRequestIndex','back'];
const location = state => Object.fromEntries(locationKeys.filter(key => state[key] !== undefined).map(key => [key, key === 'back' ? location(state.back) : state[key]]));
const child = (state, next) => ({ ...next, back: location(state) });

const formScreens = new Set(['catalogIcon','input','add','addCategory','renameCategory','catalogGroupInput','broadcastInput','testimonialLink','stockAdd','stockEdit','socialInput','promotionImage','promotionDescription','aiSetup','giveawayRecipient','ticketForumInput','supplierProfileInput','supplierBlockInput','supplierRequestInput','supplierLinkInput','supplierMarkupInput']);
const giveawayStates = {available:'Siap diklaim',claimed:'Sudah diklaim',expired:'Kedaluwarsa',revoked:'Dicabut'};
const menuView = state => {
  if (!state) return { screen: 'home' };
  const result = Object.fromEntries(['screen','filter','categoryId','groupId','groupVersion','variantId','stockId','batch','orderId','version','categoryVersion','socialId','socialField','linkVersion','aiField','promotionId','giveawayId','deletion','supplierId','supplierRevision','supplierBlock','supplierField','supplierSku','supplierRequestIndex'].filter(key => state[key] !== undefined).map(key => [key, state[key]]));
  let back = state.back;
  while (back && formScreens.has(back.screen)) back = back.back;
  if (back) result.back = menuView(back);
  return result;
};

export class AdminNavigation {
  constructor(api, transport, local, runtime = () => ({}), config = {}, reportError = () => {}) {
    this.api = api; this.transport = transport; this.local = local; this.runtime = runtime;
    this.adminUsername = config.adminUsername;
    this.menus=transport.menus; this.reportError = reportError; this.dataKey = config.dataKey;
    this.testimonials = new Testimonials(local, transport);
    this.socialLinks = new SocialLinks(local);
    this.promotions = new Promotions(api,local,transport);
    this.supplierWorkflow = new SupplierWorkflow(local);
  }

  async unavailable(message) {
    const counts = this.local.outboxSummary?.() || {};
    return this.transport.text(message.jid, screen('Admin › Koneksi', `D1 belum dapat diakses.\nKode: API_NETWORK\nTelegram: ${this.runtime().telegram ? 'Terhubung' : 'Belum terhubung'}\nAntrean keluar: ${counts.pending || 0}\n\nPeriksa status pesanan sebelum mengulang tindakan. Coba /admin setelah koneksi pulih.`, { root: true }), `${message.jid}:${message.id}:admin:offline`);
  }

  async failure(message, error, state) {
    const code = error.code?.startsWith('API_') ? error.code : error.status ? 'API_HTTP' : 'ADMIN_INTERNAL';
    const source = error.stack?.split('\n').slice(1).join('\n').match(/\/src\/[a-zA-Z0-9_./-]+\.js:\d+:\d+/)?.[0];
    this.reportError({ code, status: error.status || 0, screen: state?.screen || 'entry', errorType: error.name || 'Error', ...(source ? { source } : {}) });
    if (code === 'API_NETWORK') return this.unavailable(message);
    const detail = code === 'ADMIN_INTERNAL'
      ? 'Terjadi error pada menu admin. Gangguan ini belum menunjukkan D1 bermasalah.'
      : code === 'API_RESPONSE' ? 'Respons D1 tidak sesuai. Periksa koneksi dan status Cloudflare.'
      : error.status === 401 || error.status === 403 ? 'D1 menolak akses. Periksa CLOUDFLARE_API_TOKEN dan izin D1 pada akun terkait.'
      : error.status >= 500 ? 'D1 melaporkan gangguan layanan. Periksa status pesanan sebelum mengulang.'
      : error.message;
    return this.transport.text(message.jid, renderMessage('ADMIN · PERMINTAAN GAGAL', [`Kode: ${code}${error.status ? `\nHTTP: ${error.status}` : ''}`, detail, 'Ketik /admin untuk membuka ulang menu. Periksa status pesanan sebelum mengulang tindakan.']), `${message.jid}:${message.id}:admin:failure`);
  }

  async handle(message, owner) {
    let sequence = 0;
    const event = message.actionKey || `${message.jid}:${message.id}`;
    const ctx = {
      owner, message, state: owner.session.admin,
      send: (jid, text, context) => this.transport.text(jid, text, `${event}:admin:${sequence++}`, context),
      save: async state => { ctx.state = state; await this.api.session(owner.buyer, { ...owner.session, mode:'admin', admin: state }); },
    };
    const text = message.text.trim();
    const command = text.split(/\s+/)[0].toLowerCase();
    try {
      const review=text.match(/^\/start\s+supplier_review_([a-f0-9]{32})$/i);
      if(review && this.api.suppliers)return this.show(ctx,{screen:'supplierAiReview',supplierId:review[1].toLowerCase(),back:{screen:'suppliers',back:{screen:'settings'}}});
      const supplierPath=ctx.state?.supplierField==='path' && !['/admin','/menu','/start','/kembali','/pesanan','/chat'].includes(command);
      if (['supplierProfileInput','supplierBlockInput','supplierRequestInput','supplierLinkInput','supplierMarkupInput'].includes(ctx.state?.screen) && !message.menuOption && (!text.startsWith('/') || supplierPath)) {
        const state=ctx.state;
        if (!this.api.suppliers || message.image || message.hasDocument) return this.show(ctx,state,'Kirim konfigurasi sebagai teks.');
        if (state.screen==='supplierLinkInput' || state.screen==='supplierMarkupInput') {
          if (state.uiVersion!==UI_VERSION) return this.show(ctx,state,'Pengaturan berubah. Kirim untung per unit untuk melanjutkan.');
          const [sku,profit,...extra]=state.screen==='supplierMarkupInput' ? [null,text] :
            state.supplierSku ? [state.supplierSku,text] : text.split(/\n/).map(line=>line.trim());
          if ((state.screen==='supplierLinkInput' && !sku) || !/^\d+$/.test(profit || '') || extra.length) {
            return this.show(ctx,state,state.supplierSku || state.screen==='supplierMarkupInput' ? 'Kirim untung dalam angka rupiah.' : 'Kirim kode varian di baris pertama dan untung di baris kedua.');
          }
          try {
            if (state.screen==='supplierMarkupInput') await this.api.suppliers.setMarkup(state.variantId,state.version,Number(profit));
            else await this.api.suppliers.link(state.variantId,state.version,state.supplierId,sku,Number(profit));
          } catch(error) {
            return this.show(ctx,state,error.code?.startsWith('SUPPLIER_') ? error.message : 'Pengaturan supplier belum tersimpan.');
          }
          return this.show(ctx,{screen:'variant',variantId:state.variantId,categoryId:state.categoryId,back:{screen:'variants',categoryId:state.categoryId}},'Pengaturan tersimpan. Harga jual mengikuti modal supplier ditambah untung.');
        }
        if (message.telegramMessageId) await this.transport.client.call('deleteMessage',{chat_id:telegramId(message.jid),message_id:message.telegramMessageId}).catch(()=>{});
        try {
          if (state.screen==='supplierBlockInput') {
            if (state.supplierField) this.supplierWorkflow.replaceField(owner.buyer,state.supplierId,state.supplierBlock,state.supplierField,text);
            else this.supplierWorkflow.replace(owner.buyer,state.supplierId,state.supplierBlock,text);
            return this.show(ctx,state.back,'Perubahan tersimpan di draft.');
          }
          if (state.screen==='supplierRequestInput') {
            this.supplierWorkflow.editRequest(owner.buyer,state.supplierId,state.supplierBlock,state.supplierRequestIndex,'save',text);
            return this.show(ctx,state.back,'Request pendahuluan tersimpan di draft.');
          }
          await this.api.suppliers.save(state.supplierId,text,state.supplierRevision);
        } catch(error) {
          return this.show(ctx,state,error.code==='SUPPLIER_CONFIG' ? error.message : 'Profil belum dapat disimpan. Periksa koneksi D1.');
        }
        return this.show(ctx,{screen:'suppliers',back:{screen:'settings',back:{screen:'home'}}},'Profil supplier tersimpan. Gunakan Cek Saldo untuk menguji koneksi.');
      }
      if (ctx.state?.screen === 'aiSetup' && !message.menuOption && !text.startsWith('/')) {
        if (!message.telegramMessageId || !this.ai) return ctx.send(message.jid,'Kirim pengaturan dari chat pribadi bot utama.',null);
        await this.transport.client.call('deleteMessage',{chat_id:telegramId(message.jid),message_id:message.telegramMessageId}).catch(()=>{});
        const {aiField}=ctx.state;
        const settingsView={screen:'aiSettings',back:{screen:'home'}};
        if(!Object.hasOwn(aiSettingsFields,aiField))return this.show(ctx,settingsView,'Pilih pengaturan yang ingin diubah.');
        if(message.image || message.hasDocument)return this.show(ctx,ctx.state,'Kirim nilainya sebagai teks satu baris.');
        let result;
        try { result=await this.ai.configureField(aiField,text); }
        catch(error) {
          const detail=error.code==='AI_SETTINGS' ? error.message : 'Pengaturan belum bisa disimpan. Coba lagi.';
          return this.show(ctx,ctx.state,detail);
        }
        const notices={
          active:'Pengaturan tersimpan dan sudah aktif.',
          unchanged:'Pengaturan ini sudah aktif.',
          incomplete:'Nilai tersimpan. Isi pengaturan yang masih kosong untuk mengaktifkan AI.',
          probeFailed:'Konfigurasi belum aktif karena Responses API gagal menjawab. Cek Base URL, model, atau API key.',
        };
        return this.show(ctx,settingsView,notices[result]);
      }
      if (message.menuOption) {
        if (message.menuToken !== ctx.state?.token) ctx.state = message.menuView || { screen: 'home' };
        if (message.refreshOnly) return this.show(ctx, formScreens.has(ctx.state.screen) ? ctx.state.back || { screen: 'home' } : ctx.state, 'Tindakan pada kartu ini sudah diproses. Berikut data terbaru.');
        return await this.select(ctx, message.menuOption, event);
      }
      if (['/admin','/menu','/start'].includes(command)) {
        if(command==='/admin' && (owner.session.mode!=='admin' || !ctx.state?.compact)){
          await this.transport.send(message.jid,{text:'Mode Admin',plain:true,markup:{remove_keyboard:true}});
        }
        return await this.show(ctx,{screen:'home'});
      }
      if (shortcuts[command] && (command !== '/batal' || message.quotedId)) return await this.shortcut(ctx, command, text.slice(command.length).trim(), event);
      if (command === '/post') {
        if (text !== command || !ctx.state || ctx.state.uiVersion !== UI_VERSION || ctx.state.screen !== 'order') {
          return await ctx.send(message.jid, renderMessage('ADMIN · AUTOTESTI', ['Buka detail order Selesai dari riwayat, lalu ketik /post tanpa parameter.']), null);
        }
        if (message.quotedId) {
          let ref;
          try { ref = this.local.menuReference(message.jid,message.quotedId) || this.local.messageReference(message.jid,message.quotedId) || await this.api.message(owner.buyer, message.quotedId); }
          catch (error) { if (error.status !== 404) throw error; }
          if (ref?.kind !== 'menu' || ref.menu_token !== ctx.state.token) {
            return await ctx.send(message.jid, renderMessage('ADMIN · AUTOTESTI', ['Pesan yang dibalas bukan detail order terbaru. Ketik /post dari detail order yang sedang dibuka.']), null);
          }
        }
        return await this.postTestimonial(ctx, await this.api.order(ctx.state.orderId), true);
      }
      if (message.quotedId) {
        let ref;
        try { ref = this.local.menuReference(message.jid,message.quotedId) || this.local.messageReference(message.jid,message.quotedId) || await this.api.message(owner.buyer, message.quotedId); }
        catch (error) {
          if (error.status !== 404) throw error;
          return await ctx.send(message.jid, renderMessage('ADMIN · KONTAK', ['Referensi tidak dikenali. Tidak ada pesan yang diteruskan.', 'Buka /admin → Pesanan → pilih pesanan → Hubungi buyer.']), null);
        }
        if (ref.kind !== 'menu') return await this.contact(ctx,ref.order_id ? await this.api.order(ref.order_id) : {buyer:ref.buyer,id:'-'});
        if (!ctx.state || ctx.state.uiVersion !== UI_VERSION) return await this.show(ctx, { screen: 'home' }, 'Menu diperbarui. Mulai dari sini.');
        if (ref.menu_token !== ctx.state.token) return await this.show(ctx, ctx.state, 'Menu yang dibalas sudah lama. Pilih dari menu terbaru.');
      }
      if (legacy.has(command)) {
        const target = ['/produk','/tambahvarian','/ubahvarian','/harga','/ready','/batalsetup'].includes(command) ? 'Katalog' : ['/gagalkirim','/ulang'].includes(command) ? 'Pengaturan → Status Bot & Pengiriman' : 'Pesanan';
        const view = ctx.state?.uiVersion === UI_VERSION ? ctx.state : { screen: 'home' };
        return await this.show(ctx, view, `Perintah lama tidak dijalankan. Buka /admin → ${target}.`);
      }
      if (!ctx.state || ctx.state.uiVersion !== UI_VERSION) return await this.show(ctx, { screen: 'home' }, 'Buka menu admin untuk melanjutkan.');
      if (command === '/kembali' || command === '/batal') return await this.show(ctx,ctx.state,'Gunakan menu untuk Kembali atau Beranda.');
      if (ctx.state.screen === 'broadcastInput') {
        if (message.document) return await this.show(ctx, ctx.state, 'Kirim foto sebagai gambar, bukan dokumen.');
        if ((!message.image && !text) || text.length > 2000) return await this.show(ctx, ctx.state, 'Kirim teks 1–2000 karakter atau foto dengan caption opsional maksimal 2000 karakter.');
        let image = null;
        try { if (message.image) image = await message.image(); }
        catch (error) { return await this.show(ctx, ctx.state, error.message?.startsWith('Gambar terlalu besar') ? error.message : 'Gambar belum berhasil diunduh. Kirim ulang foto untuk broadcast.'); }
        return await this.apply(ctx, child(ctx.state, { pending: { kind:'broadcast',key:ctx.state.draft.key,text,image } }));
      }
      if (['promotionImage','promotionDescription'].includes(ctx.state.screen)) return await this.promotionInput(ctx,text);
      if (message.image) return await this.show(ctx, ctx.state, 'Gambar dan pesan dikirim langsung melalui Telegram buyer, bukan bot.');
      if (ctx.state.screen === 'socialInput' && !message.document) return await this.socialInput(ctx, text);
      if (ctx.state.screen === 'testimonialLink') {
        try {
          await this.testimonials.addTarget(text, owner.buyer);
        } catch (error) { return await this.show(ctx, ctx.state, error.message); }
        return await this.show(ctx, { screen: 'testimonials', back: { screen: 'home' } }, 'Tujuan tersimpan. Pelanggan wajib bergabung sebelum memakai bot.');
      }
      if (['stockAdd','stockEdit'].includes(ctx.state.screen)) return await this.stockInput(ctx,text,event);
      if (message.document) return await this.show(ctx,ctx.state,'File .txt hanya diterima pada Tambah stok batch.');
      if (ctx.state.screen === 'ticketForumInput') {
        try {
          if(!await this.configureSupportForum(text))return;
        } catch(error) {
          return await this.show(ctx,ctx.state,error.code==='TICKET_SETUP' ? error.message : 'Forum belum bisa diperiksa. Pastikan bot sudah menjadi admin dengan izin Kelola Topik.');
        }
        return await this.show(ctx,{screen:'ticketSettings',back:{screen:'home'}},'Forum bantuan aktif. Buyer bisa membuka klaim dari Pesanan saya.');
      }
      if (ctx.state.screen === 'giveawayRecipient') {
        if (!/^[1-9]\d{0,19}$/.test(text)) return await this.show(ctx,ctx.state,'Masukkan ID Telegram berupa angka. Penerima bisa ketik /id di bot ini.');
        return await this.createGiveaway(ctx,'tg:'+text,event);
      }
      if(ctx.state.screen==='catalogIcon'){
        const category=(await this.api.catalog()).categories.find(row=>row.id===ctx.state.categoryId);
        if(!category)return this.show(ctx,{screen:'categories'},'Katalog sudah dihapus.');
        const slug=text.trim().toLowerCase();
        if(slug!=='-'){
          try{await catalogIcon(slug);}catch(error){return this.show(ctx,ctx.state,error.message);}
        }
        this.local.authSet('catalog-icon:'+category.id,slug==='-'?null:slug);
        return this.show(ctx,{...location(ctx.state),screen:'catalogIcon',categoryId:category.id,back:ctx.state.back?.screen==='variants' && ctx.state.back.categoryId===category.id ? ctx.state.back : {screen:'variants',categoryId:category.id,back:{screen:'categories'}}},slug==='-'?'Banner default digunakan.':'Ikon katalog tersimpan.');
      }
      if (ctx.state.screen === 'input') return await this.input(ctx, text, event);
      if (ctx.state.screen === 'add') return await this.addInput(ctx, text);
      if (ctx.state.screen === 'addCategory') return await this.categoryInput(ctx, text);
      if (ctx.state.screen === 'renameCategory') return await this.renameCategoryInput(ctx, text);
      if (ctx.state.screen==='catalogGroupInput') {
        const state=ctx.state;
        if(!text || text.length>80)return this.show(ctx,state,'Kirim nama grup 1–80 karakter.');
        try {
          const group=state.groupId ? await this.api.catalogGroupAction(state.groupId,{mode:'rename',name:text,expectedVersion:state.groupVersion}) :
            await this.api.catalogGroup({name:text,key:state.draft.key});
          return this.show(ctx,{screen:'catalogGroup',groupId:group.id,back:{screen:'categories',back:{screen:'home'}}},'Grup katalog tersimpan.');
        } catch(error) {
          if(error.status===400 || error.status===409)return this.show(ctx,state,error.message);
          throw error;
        }
      }
      const option = null;
      if (!option) return await this.show(ctx, ctx.state, 'Pilihan tidak valid. Gunakan pilihan pada menu.');
      return await this.select(ctx, option, event);
    } catch (error) {
      if(message.menuOption && error.status!==409)throw error;
      if (error.status === 409) {
        const s = ctx.state;
        if (error.code === 'API_AUTOGOPAY_CANCEL') return this.show(ctx, {screen:'order',orderId:error.orderId,back:{screen:'orders',filter:'all'}}, error.message);
        if (s?.screen?.startsWith('giveaway')) return this.show(ctx,{screen:'giveaways',back:{screen:'home'}},error.message);
        if (s?.orderId && error.code==='API_GIVEAWAY_DELIVERY_STARTED') return this.show(ctx,{screen:'order',orderId:s.orderId,back:{screen:'orders',filter:'all'}},error.message);
        if (s?.pending?.kind === 'category') return this.show(ctx, s.back || { screen: 'categories' }, error.message);
        if (s?.pending?.kind === 'categoryEdit') return this.show(ctx, { screen: 'variants', categoryId: s.categoryId, back: { screen: 'categories' } }, error.message);
        const target = s?.orderId ? { screen: 'order', orderId: s.orderId, back: { screen: 'orders', filter: 'all' } } : s?.variantId ? { screen: 'variant', variantId: s.variantId, categoryId: s.categoryId, back: { screen: 'variants', categoryId: s.categoryId } } : { screen: 'home' };
        return this.show(ctx, target, 'Data sudah berubah. Periksa detail terbaru dan pilih tindakan lagi.');
      }
      return this.failure(message, error, ctx.state);
    }
  }


  async orderMenu(message,owner,menu,index) {
    const order=await this.api.order(menu.orderId);
    const ctx={owner,message,state:{screen:'order',orderId:order.id,version:order.version,back:{screen:'orders',filter:'all'}},send:(jid,text,context)=>this.transport.text(jid,text,message.id+':'+randomUUID(),context),save:async state=>{ctx.state=state;await this.api.session(owner.buyer,{...owner.session,admin:state});}};
    if(!order.buyer.startsWith('tg:'))return this.show(ctx,ctx.state,'Riwayat WhatsApp hanya dapat dibaca.');
    const choice=menu.options[index];
    if(choice.id==='contact')return this.contact(ctx,order);
    if(message.repeated || order.status!==menu.status || menu.version !== undefined && order.version !== menu.version || !orderActions(order).some(a=>a.id===choice.id))return this.show(ctx,ctx.state,'Status pesanan berubah. Pilih tindakan dari detail terbaru.');
    return this.select(ctx,{type:'orderAction',id:choice.id},message.actionKey || message.id);
  }

  async contact(ctx,order) {
    const {message}=ctx;
    const support=this.transport.support;
    if(!support || !order.buyer.startsWith('tg:'))return ctx.send(message.jid,buyerContact(order),null);
    const url=await support.openAdminTopic(order.buyer);
    const button={text:'Buka Topik Buyer',url};
    const keyboard=message.cardKeyboard;
    if(keyboard?.some(row=>row.some(item=>item.callback_data===message.buttonReply))){
      try {
        const refreshed=keyboard.map(row=>row
          .filter(item=>item.text!=='Buka Topik Buyer' || !item.url)
          .flatMap(item=>item.callback_data===message.buttonReply ? [button,{text:'Perbarui Topik',callback_data:message.buttonReply}] : [item])
        ).filter(row=>row.length);
        return await this.transport.client.call('editMessageReplyMarkup',{
          chat_id:telegramId(message.jid),message_id:Number(message.cardId),
          reply_markup:{inline_keyboard:refreshed},
        });
      } catch(error) {
        if(error.notModified)return;
        if(!error.editUnavailable && error.status!==400)throw error;
      }
    }
    return this.transport.send(message.jid,{text:'Topik chat buyer siap dibuka.',markup:{inline_keyboard:[[button]]}});
  }

  async shortcut(ctx, command, reason, event) {
    if (command === '/batal' && !reason) reason = 'Dibatalkan admin.';
    const reply = text => ctx.send(ctx.message.jid, renderMessage('ADMIN · SHORTCUT', [text]), null);
    if (!ctx.message.quotedId) return reply(`Reply notifikasi order atau bukti pembayaran dengan ${command}${requiresReason(shortcuts[command]) ? ' alasan' : ''}. ID tidak perlu diketik.`);
    let ref = this.local.messageReference?.(ctx.message.jid, ctx.message.quotedId);
    if (!ref) {
      try { ref = await this.api.message(ctx.owner.buyer, ctx.message.quotedId); }
      catch (error) { if (error.status !== 404) throw error; }
    }
    if (!ref?.order_id || ref.kind === 'menu') return reply('Pesan yang dibalas tidak memiliki referensi order. Reply notifikasi order atau foto bukti pembayaran dari bot.');
    const order = await this.api.order(ref.order_id);
    if (order.buyer !== ref.buyer) return reply('Referensi buyer tidak cocok dengan order. Tidak ada perubahan.');
    if(!order.buyer.startsWith('tg:'))return reply('Riwayat WhatsApp hanya dapat dibaca.');
    const action = command === '/selesai' && order.status === 'refund_pending' ? 'refund_complete' : shortcuts[command];
    if (!orderActions(order).some(option => option.id === action)) return reply(`ID: ${order.id}\nStatus: ${orderStatus(order)}\nTindakan ${command} tidak tersedia untuk status ini. Tidak ada perubahan.`);
    if (requiresReason(action) && (!reason || reason.length > 2000)) return reply(`Reply pesan yang sama dengan ${command} alasan (1–2000 karakter).`);
    const pending = { action, reason: requiresReason(action) ? reason : '', key: `${event}:order:${action}`, version: order.version };
    const updated = await executeOrderAction(this.api, order, pending, this.transport.autoPayment);
    await notifyOrderAction(updated, pending, ctx.send, Boolean(this.transport.support));
    if (action === 'complete') await this.postTestimonial(ctx, updated);
    return ctx.send(ctx.message.jid, renderMessage('ADMIN · PESANAN', [`ID: ${updated.id}\nBuyer: ${phone(updated.buyer)}\nStatus: ${orderStatus(updated)}`, updated.status === 'processing' && updated.delivery_mode === 'auto' ? 'Barang dikirim otomatis. Status akan menjadi Selesai setelah seluruh kiriman berhasil, tanpa perlu perintah penyelesaian manual.' : updated.status === 'processing' ? '/selesaikan jika pesanan sudah selesai di proses\n/refund alasan - Tawarkan refund ke buyer' : updated.status === 'refund_pending' ? updated.refund_accepted ? 'Buyer sudah menyetujui refund. Kembalikan uang, lalu reply /selesai.' : 'Tunggu buyer mengetik /setujui sebelum mengembalikan uang.' : ['awaiting_payment','awaiting_proof','review'].includes(updated.status) ? 'Reply /batal untuk membatalkan pesanan.' : '']), { buyer: updated.buyer, orderId: updated.id, role: 'admin', kind: 'relay', purpose: 'transaction' });
  }

  async apply(ctx, state) {
    ctx.state = state;
    return this.execute(ctx);
  }

  async postTestimonial(ctx, order, manual = false) {
    const result = await this.testimonials.post(order);
    if (manual || result.status !== 'disabled') {
      await ctx.send(ctx.message.jid, renderMessage('ADMIN · AUTOTESTI', [`ID: ${order.id}`, result.message, order.status === 'completed' ? 'Status order tetap Selesai.' : '']), null);
    }
  }

  async show(ctx, view, notice = '') {
    if (!notice && formScreens.has(view.screen) && ctx.message.menuOption && ctx.message.menuToken !== ctx.owner.session.admin?.token) notice = 'Formulir dimulai dari awal. Draft sebelumnya tidak digunakan.';
    const parent=adminParent(view.screen);
    const back=parent && (!view.back || view.back.screen==='home') ? {screen:parent,back:{screen:'home'}} : view.back;
    const s = {...view,back,compact:true,uiVersion:UI_VERSION,at:Date.now(),token:randomUUID(),options:{} };
    const menu = [];
    let path = 'Admin';
    let body;
    const choices = entries => {
      menu.push(...entries);
      return '';
    };
    const list = (items, label, type) => choices(items.map(item => ({ id: item.id || item.conversation_id, type, label: label(item) })));
    if (s.screen === 'home') {
      const summary = await this.api.adminSummary();
      body = `*Perlu ditangani*\n${summary.review} pembayaran menunggu verifikasi\n${summary.cancellations} permintaan pembatalan\n${summary.processing} pesanan sedang diproses`;
      choices([
        {type:'go',screen:'orderGroups',label:'Pesanan'},
        {type:'go',screen:'categories',label:'Katalog'},
        {type:'go',screen:'customers',label:'Pelanggan'},
        {type:'go',screen:'settings',label:'Pengaturan'},
      ]);
    } else if(s.screen==='customers'){
      path+=' › Pelanggan';
      body=choices(customerTools);
    } else if(s.screen==='settings'){
      path+=' › Pengaturan';
      body=choices([...adminSettings,...(this.api.suppliers?[{type:'go',screen:'suppliers',label:'Supplier API'}]:[])]);
      if(this.ai)choices([{type:'go',screen:'aiSettings',label:'Pengaturan AI'}]);
    } else if (s.screen === 'ticketSettings') {
      path += ' › Pengaturan › Forum Bantuan Buyer';
      body=this.transport.support ? 'Forum bantuan aktif: '+this.transport.support.forumId : 'Forum bantuan belum disetel.';
      choices([{type:'go',screen:'ticketForumInput',label:'Atur Forum Bantuan',buttonText:'Atur Forum Bantuan'}]);
    } else if (s.screen === 'ticketForumInput') {
      path += ' › Pengaturan › Forum Bantuan Buyer › Atur Forum Bantuan';
      body='Buka profil grup admin privat dan salin link undangannya. Tempel link di sini.\n\nPastikan Topik aktif dan bot adalah admin dengan izin Kelola Topik. Telegram bisa meminta kamu memilih grup untuk mengonfirmasi tujuan.';
    } else if (s.screen === 'giveaways') {
      path += ' › Giveaway';
      body = 'Satu link memberi satu unit gratis dan berlaku 24 jam.';
      choices([{type:'go',screen:'giveawayCategories',label:'Buat Giveaway',buttonText:'Buat Giveaway'}]);
      const {items}=await this.api.giveaways();
      for (const item of items) choices([{type:'go',screen:'giveawayDetail',giveawayId:item.id,label:item.product+' · '+item.variant+'\n'+giveawayStates[item.state]+' · '+date(item.created_at)+' WIB'}]);
    } else if (s.screen === 'giveawayCategories' || s.screen === 'giveawayVariants' || s.screen === 'giveawayRecipient') {
      path += ' › Giveaway › Buat Giveaway';
      const {categories,variants}=await this.api.catalog();
      const eligible=variants.filter(variant=>!variant.supplier_id);
      if (s.screen==='giveawayCategories') {
        body=eligible.length ? 'Pilih produk untuk Giveaway.' : 'Belum ada varian yang bisa dipakai. Giveaway mendukung varian manual atau stok lokal.';
        choices(categories.filter(category=>eligible.some(variant=>variant.category_id===category.id)).map(category=>
          ({type:'go',screen:'giveawayVariants',categoryId:category.id,label:category.name})));
      } else if (s.screen==='giveawayVariants') {
        const rows=eligible.filter(variant=>variant.category_id===s.categoryId);
        body=rows.length ? 'Pilih varian untuk Giveaway.' : 'Katalog ini belum memiliki varian manual atau stok lokal untuk Giveaway.';
        choices(rows.map(variant=>
          ({type:'go',screen:'giveawayRecipient',categoryId:s.categoryId,variantId:variant.id,label:variant.name+'\n'+availability(variant)})));
      } else {
        const variant=variants.find(row=>row.id===s.variantId);
        if (!variant || variant.supplier_id) return this.show(ctx,{screen:'giveawayVariants',categoryId:s.categoryId,back:{screen:'giveawayCategories'}},
          variant ? 'Giveaway hanya mendukung varian manual atau stok lokal.' : 'Varian sudah dihapus.');
        body=variant.name+'\n1 unit · '+money(0)+' · 24 jam\n\nKetik ID Telegram untuk mengunci link ke penerima. Untuk link terbuka, pilih Siapa saja dengan link.';
        choices([{type:'createOpenGiveaway',variantId:s.variantId,label:'Siapa saja dengan link'}]);
      }
    } else if (s.screen === 'giveawayDetail' || s.screen === 'giveawayRevoke') {
      path += ' › Giveaway';
      const gift=await this.api.giveaway(s.giveawayId);
      body=`${gift.product}\n${gift.variant}\n1 unit · ${money(0)}\nStatus: ${giveawayStates[gift.state]}\nPenerima: ${gift.recipient ? phone(gift.recipient) : 'Siapa saja dengan link'}\nBerlaku sampai: ${date(gift.expires_at)} WIB`;
      const username=this.transport.client?.me?.username;
      if (gift.state==='available' && s.screen==='giveawayDetail') {
        if (username) body+='\n\nSalin link untuk penerima\nhttps://t.me/'+username+'?start=giveaway_'+gift.id;
        choices([{type:'go',screen:'giveawayRevoke',giveawayId:gift.id,label:'Cabut link'}]);
      }
      if (gift.state==='available' && s.screen==='giveawayRevoke') {
        body+='\n\nCabut akses klaim untuk link ini?';
        choices([{type:'revokeGiveaway',giveawayId:gift.id,label:'Ya, cabut link'}]);
      }
      if (gift.order_id) choices([{type:'order',id:gift.order_id,label:'Buka pesanan '+gift.order_id}]);
    } else if (s.screen === 'paymentSettings') {
      path += ' › Pengaturan › AutoGoPay';
      const enabled=await this.transport.autoPayment.enabled();
      body='GoPay Merchant: '+(enabled?'ON':'OFF (manual)')+'\nAPI key: '+(this.transport.autoPayment.config.autogopayKey?'Tersedia':'Belum diatur')+'\nBerlaku untuk pesanan baru.';
      choices([{type:'toggleAutoGoPay',enabled:!enabled,label:enabled?'Nonaktifkan AutoGoPay':'Aktifkan AutoGoPay'}]);
    } else if (s.screen === 'aiSettings' && this.ai) {
      path += ' › Pengaturan › AI';
      const settings=this.ai.settings();
      const draft=this.ai.settingsDraft();
      const values=draft || settings || {};
      body=this.ai.summary();
      if(settings?.username)body+='\nhttps://t.me/'+settings.username;
      choices(Object.entries(aiSettingsFields).map(([aiField,{label}])=>{
        const title=(values[aiField]?'Ubah ':'Isi ')+label;
        return {type:'go',screen:'aiSetup',aiField,label:title,buttonText:title};
      }));
      if(draft && settings)choices([{type:'discardAiDraft',label:'Buang perubahan tertunda',buttonText:'Buang Perubahan Tertunda'}]);
    } else if (s.screen === 'aiSetup' && this.ai) {
      if(!Object.hasOwn(aiSettingsFields,s.aiField))return this.show(ctx,{screen:'aiSettings',back:{screen:'home'}});
      const {label,prompt}=aiSettingsFields[s.aiField];
      path+=' › Pengaturan › AI › '+label;
      body=prompt;
    } else if (s.screen === 'socialLinks') {
      path += ' › Pengaturan › Link Publik Toko';
      const links = this.socialLinks.list();
      body = links.length ? 'Judul dan link ditampilkan di bawah katalog.' : 'Belum ada link. Tambahkan grup, saluran, atau media sosial.';
      list(links, link => link.title, 'socialLink');
      choices([{type:'go', screen:'socialInput', label:'Tambah link'}]);
    } else if (s.screen === 'socialLink' || s.screen === 'socialInput') {
      path += ' › Pengaturan › Link Publik Toko';
      const link = s.socialId && this.socialLinks.list().find(link => link.id === s.socialId);
      if (s.socialId && !link) return this.show(ctx, {screen:'socialLinks', back:{screen:'home'}}, 'Link sudah dihapus.');
      if (s.screen === 'socialLink') {
        s.linkVersion = link.version;
        body = '*' + link.title + '*\n' + link.url;
        choices([{type:'go',screen:'socialInput',socialId:link.id,socialField:'title',linkVersion:link.version,label:'Ubah judul'}, {type:'go',screen:'socialInput',socialId:link.id,socialField:'url',linkVersion:link.version,label:'Ubah link'}, {type:'deleteSocial',label:'Hapus link'}]);
      } else {
        path += link ? ' › Ubah ' + (s.socialField === 'title' ? 'judul' : 'link') : ' › Tambah link';
        s.draft ||= {id:randomUUID()};
        body = s.socialField === 'url' ? 'Kirim link HTTPS (maksimal 512 karakter).' : 'Ketik judul satu baris (1–80 karakter).';
        if (s.draft.title) body = 'Judul: ' + s.draft.title + '\n\n' + body;
      }
    } else if (s.screen === 'testimonials') {
      path += ' › Pengaturan › Channel Wajib Gabung';
      const settings = this.testimonials.settings();
      const main = settings.targets.find(target=>target.id===settings.channelId);
      body = `Channel Utama: ${main?.name || 'Belum dipilih'}\nAutotesti: ${settings.enabled ? 'Aktif' : 'Nonaktif'}\n\nSemua channel dan grup dalam daftar wajib diikuti pelanggan.`;
      choices([
        {type:'go',screen:'testimonialLink',label:'Tambah Channel atau Grup'},
        {type:'go',screen:'mainChannel',label:'Atur Channel Utama'},
        {type:'go',screen:'requiredChats',label:'Daftar Wajib Gabung'},
        {type:'toggleTestimonial',enabled:!settings.enabled,label:settings.enabled ? 'Nonaktifkan autotesti' : 'Aktifkan autotesti'}
      ]);
    } else if (s.screen === 'mainChannel' || s.screen === 'requiredChats') {
      const settings = this.testimonials.settings();
      const selecting = s.screen === 'mainChannel';
      const targets = selecting ? settings.targets.filter(target=>target.type==='channel') : settings.targets;
      path += selecting ? ' › Pengaturan › Channel Wajib Gabung › Atur Channel Utama' : ' › Pengaturan › Channel Wajib Gabung › Daftar Wajib Gabung';
      body = selecting
        ? (targets.length ? 'Pilih satu channel untuk testimoni dan promosi katalog.' : 'Tambahkan channel terlebih dahulu.')
        : (targets.length ? 'Pilih tujuan yang ingin dihapus dari daftar wajib gabung.' : 'Belum ada channel atau grup wajib gabung.');
      list(targets,target=>target.name+' · '+(target.id===settings.channelId?'Channel Utama':target.type==='channel'?'Channel':'Grup')+
        (target.link ? '' : '\nLink belum tersedia. Tambahkan ulang untuk memperbarui.'),selecting?'selectMainChannel':'removeRequiredChat');
    } else if (s.screen === 'testimonialLink') {
      path += ' › Pengaturan › Channel Wajib Gabung › Tambah Channel atau Grup';
      body = 'Kirim @username, link publik t.me, atau ID chat negatif untuk tujuan privat.\nBot harus menjadi admin untuk mengecek anggota. Untuk membuat link gabung privat, beri izin mengundang pengguna.';
    } else if (s.screen === 'broadcast') {
      path += ' › Broadcast';
      const counts = this.local.broadcastSummary();
      const customers = (await this.recipients()).length;
      body = `*PELANGGAN BOT*\nTotal pelanggan: *${customers}*\n\nAntrean saat ini: ${counts.pending}`;
      choices([{ type: 'newBroadcast', label: 'Tulis broadcast' }, { type: 'refresh', label: 'Perbarui status' }, ...(counts.pending ? [{ type: 'cancelBroadcast', label: 'Hentikan sisa antrean broadcast' }] : [])]);
    } else if (s.screen === 'broadcastInput') {
      path += ' › Broadcast › Tulis pesan';
      body = 'Kirim teks (1–2000 karakter) atau foto dengan caption opsional maksimal 2000 karakter.\nGambar maksimal 5 MB.\n\nBroadcast langsung masuk antrean setelah dikirim di sini. Pilih Kembali pada menu untuk batal.';
    } else if (s.screen === 'orderGroups') {
      path += ' › Pesanan';
      body = choices([
        ...[['review','Menunggu verifikasi'],['processing','Sedang diproses'],['cancellation','Permintaan pembatalan'],['refund','Refund']].map(([filter,label]) => ({ type: 'go', screen: 'orders', filter, label })),
        ...(this.api.suppliers?[{type:'go',screen:'orders',filter:'supplier_attention',label:'Perlu ditangani · Supplier'}]:[]),
        { type: 'go', screen: 'filters', label: 'Semua pesanan & riwayat' },
      ]);
    } else if (s.screen === 'filters') {
      path += ' › Pesanan › Filter';
      const filters = [['completed','Selesai'],['all','Semua status'],['awaiting_payment','Belum membayar'],['awaiting_proof','Menunggu bukti'],['review','Menunggu verifikasi'],['processing','Sedang diproses'],['refund','Menunggu refund'],['cancelled','Dibatalkan'],['refunded','Refund selesai']];
      body = choices(filters.map(([filter,label]) => ({ type: 'go', screen: 'orders', filter, label })));
    } else if (s.screen === 'orders') {
      path += ` › Pesanan › ${groupLabels[s.filter]}`;
      const result = await this.api.adminOrders(s.filter);
      list(result.items, o => o.id, 'order');
      body = result.items.length ? '' : 'Belum ada pesanan pada daftar ini.';
    } else if (s.screen === 'order') {
      const order = await this.api.order(s.orderId);
      s.version = order.version;
      path += ' › Pesanan › Detail';
      body = `${orderDetails(order)}${order.status === 'review' ? '\nPeriksa uang masuk sebelum menyetujui.\n' : ''}\n${choices((await orderMenuActions(order,this.transport.support)).map(a => ({ ...a, type: 'orderAction' })))}`;
      if (order.delivery_mode === 'auto') choices([{type:'orderStock',label:'Lihat barang yang dialokasikan'}]);

    } else if (s.screen === 'stockList') {
      path += ' › Gudang › Stok tersedia';
      const {items}=await this.api.stock(s.variantId);
      body=items.length ? '' : 'Belum ada stok tersedia.';
      choices(items.map((item,index)=>({type:'stockItem',id:item.id,label:'Stok '+(index+1)})));
    } else if (s.screen === 'stockItem') {
      const item=await this.api.stockItem(s.stockId);
      s.version=item.version;s.variantId=item.variant_id;
      path += ' › Gudang › Detail stok';
      body='Status: '+({available:'Tersedia',reserved:'Dipesan',sold:'Terjual'}[item.state])+'\n\n'+literal(decryptStock(item.payload,this.dataKey));
      if(item.state==='available')choices([{type:'editStock',label:'Edit isi stok'},{type:'deleteStock',label:'Hapus stok permanen'}]);
    } else if (s.screen === 'orderStock') {
      path += ' › Pesanan › Barang';
      const {items}=await this.api.orderStock(s.orderId);
      body=items.map((item,i)=>'Barang '+(i+1)+'\n'+literal(decryptStock(item.payload,this.dataKey))).join('\n\n────────────────────\n\n') || 'Tidak ada stok yang terikat pada order ini.';
    } else if (s.screen === 'stockAdd' || s.screen === 'stockEdit') {
      path += ' › Gudang › '+(s.screen==='stockEdit'?'Edit stok':s.batch?'Tambah batch':'Tambah satuan');
      body=s.screen==='stockEdit' ? 'Isi saat ini:\n'+literal(decryptStock((await this.api.stockItem(s.stockId)).payload,this.dataKey))+'\n\nKirim seluruh isi pengganti (1–2000 karakter).' : s.batch ? 'Kirim batch sebagai teks atau file .txt UTF-8 maksimal 256 KiB.\nPisahkan unit dengan baris ---\nMaksimal 100 unit; masing-masing 1–2000 karakter. Seluruh batch diperiksa sebelum disimpan.' : 'Kirim isi satu paket barang (1–2000 karakter).';
    } else if (s.screen==='catalogGroupInput') {
      path += s.groupId?' › Katalog › Ubah Nama Grup':' › Katalog › Tambah Grup';
      body='Kirim nama grup katalog, maksimal 80 karakter.';
    } else if (s.screen==='catalogGroupPicker') {
      const {categories,groups=[]}=await this.api.catalog();
      const category=categories.find(row=>row.id===s.categoryId);
      if(!category)return this.show(ctx,{screen:'categories'},'Katalog sudah tidak tersedia.');
      path += ' › Katalog › Pilih Grup';
      body='Pilih grup untuk '+literal(category.name)+'.';
      choices(catalogEntries([],groups).map(group=>({type:'assignCatalogGroup',id:group.id,label:group.name})));
      if(category.group_id!=null)choices([{type:'assignCatalogGroup',id:null,label:'Lepas dari grup',buttonOnly:true}]);
      if(!groups.length)body+='\nTambahkan grup terlebih dahulu dari halaman utama katalog.';
    } else if (['categories','catalogGroup','variants','variant'].includes(s.screen)) {
      const { categories, variants,groups=[] } = await this.api.catalog();
      const category = categories.find(c => c.id === s.categoryId);
      path += ' › Katalog';
      if (s.screen === 'categories' || s.screen==='catalogGroup') {
        const group=groups.find(row=>row.id===s.groupId);
        if(s.screen==='catalogGroup' && !group)return this.show(ctx,{screen:'categories'},'Grup sudah dihapus.');
        if(group)s.groupVersion=group.version;
        path+=group?' › '+literal(group.name):'';
        const entries=catalogEntries(categories,groups,group?.id);
        choices(entries.map(item=>({type:item.type,id:item.id,
          label:item.type==='catalogGroup' ? item.name+' · Grup' : item.name+' ('+variants.filter(v=>v.category_id===item.id && !v.archived).length+')',
        })));
        body=entries.length?'':'Belum ada katalog.';
        if(group)choices([{type:'editCatalogGroup',label:'Ubah nama grup',buttonOnly:true},{type:'deleteCatalogGroup',label:'Hapus grup',buttonOnly:true}]);
        else choices([{type:'addCategory',label:'Tambah katalog',buttonOnly:true},{type:'addCatalogGroup',label:'Tambah grup katalog',buttonOnly:true}]);
      } else if (s.screen === 'variants') {
        if (!category) return this.show(ctx, { screen: 'categories', back: { screen: 'home' } }, 'Katalog sudah dihapus atau tidak tersedia.');
        s.categoryVersion = category.version;
        path = `${category.name} (${variants.filter(v => v.category_id === s.categoryId && !v.archived).length})`;
        const rows = variants.filter(v => v.category_id === s.categoryId && !v.archived);
        const previews=await supplierPrices(this.api,rows);
        choices(rows.map(v=>({id:v.id,type:'variant',catalogRows:[catalogTableRow(v,previews)],
          label:v.name+' · '+(listedPrice(v,previews)==null?'Harga belum tersedia':money(listedPrice(v,previews)))})));
        const group=groups.find(row=>row.id===category.group_id);
        body=[group?'Grup: '+literal(group.name):'',rows.length?'':'Belum ada varian.'].filter(Boolean).join('\n');
        choices([
          {type:'pickCatalogGroup',label:group?'Pindahkan atau lepas grup':'Pilih grup',buttonOnly:true},
          {type:'promoteCategory',label:'Promosikan katalog',buttonOnly:true},
          {type:'addVariant',label:'Tambah varian',buttonOnly:true},
          {type:'setCatalogIcon',label:'Atur ikon katalog',buttonOnly:true},
          {type:'renameCategory',label:'Ubah nama katalog',buttonOnly:true},
          {type:'deleteCategory',label:'Hapus katalog',buttonOnly:true},
        ]);
      } else {
        const variant = variants.find(v => v.id === s.variantId);
        if (!variant) throw Object.assign(new Error('Varian tidak ditemukan.'), { status: 404 });
        s.categoryId = variant.category_id;
        s.version = variant.version;
        path += ` › ${categories.find(c => c.id === variant.category_id).name} › Detail`;
        const [previews,supplier]=await Promise.all([
          supplierPrices(this.api,[variant]),variant.supplier_id && this.api.suppliers?.get(variant.supplier_id).catch(()=>null),
        ]);
        body = `${variantDetails(variant,listedPrice(variant,previews),hasSupplierMarkup(variant)?listedStock(variant,previews):null,supplier?.name)}\n\n${choices([
          ...(!hasSupplierMarkup(variant)?[{ type: 'edit', id: 'price', label: 'Ubah harga' }]:[]), { type: 'edit', id: 'name', label: 'Ubah nama' }, { type: 'edit', id: 'terms', label: 'Ubah deskripsi' },
          ...(variant.supplier_id?[{type:'edit',id:'delivery_template',label:'Atur Pesan Penyerahan'}]:[]),
          ...(variant.delivery_mode === 'auto' ? [
            {type:'addStock',label:'Tambah stok satuan'},
            {type:'addStock',batch:true,label:'Tambah stok batch'},
            {type:'stockList',label:'Lihat stok tersedia'},
            {type:'deleteAllStock',label:'Hapus semua stok tersedia'},
          ] : [{ type: 'variantAction', id: 'ready', ready: !variant.ready, label: variant.ready ? 'Tandai Kosong' : 'Tandai Ready' }]),
          ...(!variant.supplier_id ? [{type:'variantAction',id:'delivery',deliveryMode:variant.delivery_mode==='auto'?'manual':'auto',label:variant.delivery_mode==='auto'?'Ubah ke Manual':'Ubah ke Otomatis'}] : []),
          ...(this.api.suppliers && variant.delivery_mode==='manual' ? [
            {type:'supplierPicker',label:variant.supplier_id?'Ubah sumber supplier':'Hubungkan supplier'},
            ...(variant.supplier_id?[{type:'supplierMarkup',label:'Ubah keuntungan'},{type:'supplierUnlink',label:'Lepas supplier'}]:[]),
          ] : []),
          { type: 'variantAction', id: 'delete', label: 'Hapus varian permanen' },
        ])}`;
      }
    } else if (s.screen === 'suppliers' || s.screen === 'supplierPicker') {
      path += s.screen==='suppliers' ? ' › Pengaturan › Supplier API' : ' › Katalog › Sumber Supplier';
      const profiles=await this.api.suppliers.list();
      body=profiles.length ? 'Pilih supplier.' : 'Belum ada profil supplier. Tambahkan profil melalui Pengaturan → Supplier API.';
      choices(profiles.map(profile=>({type:s.screen==='suppliers'?'supplierDetail':'supplierSku',id:profile.id,label:profile.name})));
      if (s.screen==='suppliers') {
        choices([{type:'go',screen:'supplierSetup',label:'Tambah supplier',buttonOnly:true},{type:'supplierGuide',label:'Panduan setup',buttonOnly:true}]);
        const proposal=this.local.authGet(supplierProposalKey(ctx.owner.buyer));
        if(proposal)choices([{type:'supplierAiReview',id:proposal.id,label:'Draf dari AI',buttonOnly:true}]);
      }
    } else if (s.screen === 'supplierDetail') {
      path += ' › Pengaturan › Supplier API';
      const row=await this.api.suppliers.get(s.supplierId);
      if (!row) return this.show(ctx,s.back,'Profil supplier tidak ditemukan.');
      s.supplierRevision=row.revision;
      body=row.name;
      choices([{type:'supplierBalance',label:'Cek saldo'},{type:'supplierTest',label:'Tes Saldo & Katalog'},{type:'supplierCustom',label:'Ubah alur supplier'},{type:'supplierProfileForm',label:'Impor Profil JSON'}]);
    } else if (s.screen === 'supplierSetup') {
      path += ' › Pengaturan › Tambah Supplier';
      body='Pilih Susun alur supplier untuk mengisi per bagian. Pilih Impor Profil JSON kalau sudah punya konfigurasi lengkap.';
      choices([{type:'supplierCustom',label:'Susun alur supplier'},{type:'supplierProfileForm',label:'Impor Profil JSON'},{type:'supplierGuide',label:'Panduan setup',buttonOnly:true}]);
      const username=this.ai?.settings()?.username;
      if(username)choices([{type:'supplierAiLink',label:'Setup lewat Mazy Agent',url:'https://t.me/'+username+'?start=supplier',buttonOnly:true}]);
    } else if (s.screen === 'supplierAiReview') {
      path += ' › Supplier API › Draf dari AI';
      const proposal=this.local.authGet(supplierProposalKey(ctx.owner.buyer));
      if(proposal?.id!==s.supplierId)return this.show(ctx,s.back,'Draf sudah berubah atau sudah diaktifkan.');
      const {profile,notes,sources}=proposal;
      body=[literal(profile.name),proposal.supplierId?'Draf perubahan · Belum diuji':'Valid · Belum diuji',literal(profile.baseUrl),'',
        ...['balance','catalog','purchase','status'].map(block=>supplierBlocks[block].label+' · '+literal(profile[block].method+' '+profile[block].path.split('?')[0])),
        ...notes.map(note=>literal(note)),'','Sumber dokumentasi',...sources.map(source=>literal(source))].join('\n');
      choices([{type:'supplierAiOpen',label:'Buka draf untuk diedit'},{type:'supplierAiJson',label:'Lihat JSON draf',buttonOnly:true}]);
    } else if (s.screen === 'supplierGuide') {
      path += ' › Supplier API › Panduan';
      body='Pilih bagian untuk melihat arti properti dan cara mengisinya.';
      choices([{type:'supplierGuideTopic',id:'steps',label:'Langkah setup'},...Object.entries(supplierHelpTopics).map(([id,{label}])=>({type:'supplierGuideTopic',id,label}))]);
      choices([{type:'supplierExample',label:'Contoh JSON lengkap',buttonOnly:true}]);
    } else if (s.screen === 'supplierWorkflow') {
      path += ' › Pengaturan › Alur Supplier';
      const {profile,ai,tested}=this.supplierWorkflow.get(ctx.owner.buyer,s.supplierId);
      body=Object.entries(supplierBlocks).map(([key,{label}])=>{
        const value=key==='connection' ? profile.name : profile[key]?.path;
        return label+(value ? ' · '+(key==='connection' ? value : profile[key].method+' '+value.split('?')[0]).slice(0,150) : ' · Belum diisi');
      }).join('\n');
      choices(Object.entries(supplierBlocks).map(([id,{label}])=>({type:'supplierEditBlock',id,label})));
      if(ai){
        body=(tested?'Saldo & katalog telah diuji':'Perlu uji saldo & katalog')+'\n\n'+body;
        choices([{type:'supplierAiKey',label:'Isi API key',buttonOnly:true}]);
      }
      choices([{type:'supplierTest',draft:true,label:'Uji saldo & katalog'},
        ...(!ai || tested?[{type:'supplierSave',label:ai?'Aktifkan supplier':'Simpan profil'}]:[]),
        {type:'supplierGuide',label:'Panduan setup',buttonOnly:true}]);
    } else if (s.screen === 'supplierBlock') {
      path += ' › Alur Supplier › '+supplierBlocks[s.supplierBlock].label;
      body='Pilih field yang ingin diatur.';
      choices(Object.entries(supplierFields[s.supplierBlock]).map(([id,label])=>({type:'supplierEditField',id,label})));
      choices([{type:'supplierRequests',label:'Request pendahuluan',buttonOnly:true},{type:'supplierEditBlockJSON',label:'Tempel JSON blok',buttonOnly:true}]);
    } else if (s.screen === 'supplierRequests') {
      path += ' › Alur Supplier › Request Pendahuluan';
      const requests=this.supplierWorkflow.requests(ctx.owner.buyer,s.supplierId,s.supplierBlock);
      body=s.supplierBlock==='connection' ? 'Request ini dijalankan sebelum setiap operasi supplier.' : 'Request ini dijalankan sebelum endpoint utama blok ini.';
      choices(requests.map((step,index)=>({type:'supplierRequestDetail',id:index,label:(index+1)+'. '+(step.method || '')+' '+String(step.path || '').split('?')[0]})));
      if (requests.length<3) choices([{type:'supplierRequestEdit',id:requests.length,label:'Tambah request',buttonOnly:true}]);
    } else if (s.screen === 'supplierRequestDetail') {
      path += ' › Alur Supplier › Request Pendahuluan';
      const requests=this.supplierWorkflow.requests(ctx.owner.buyer,s.supplierId,s.supplierBlock);
      const step=requests[s.supplierRequestIndex];
      if (!step) return this.show(ctx,s.back,'Request sudah berubah.');
      body=(step.method || '')+' '+String(step.path || '').split('?')[0]+'\nVariabel hasil: '+Object.keys(step.capture || {}).join(', ');
      choices([{type:'supplierRequestEdit',id:s.supplierRequestIndex,label:'Ubah request'},{type:'supplierRequestMove',id:'remove',label:'Hapus request'}]);
      if (s.supplierRequestIndex>0) choices([{type:'supplierRequestMove',id:'up',label:'Geser ke atas'}]);
      if (s.supplierRequestIndex+1<requests.length) choices([{type:'supplierRequestMove',id:'down',label:'Geser ke bawah'}]);
    } else if (s.screen === 'supplierRequestInput') {
      path += ' › Alur Supplier › Request Pendahuluan';
      body='Kirim objek JSON request. capture menyimpan field respons sebagai variabel. Pakai {{vars.token}} di header request berikutnya.\n\n'+
        supplierJSON({method:'POST',path:'/token',body:{key:'{{apiKey}}'},capture:{token:'data.access_token'}});

    } else if (s.screen === 'supplierBlockInput') {
      path += ' › Pengaturan › Alur Supplier';
      if (s.supplierField) {
        const example=supplierBlocks[s.supplierBlock].example[s.supplierField];
        const shown=s.supplierField==='apiKey' ? '' : example===undefined ? '' : '\n\nContoh '+(typeof example==='string' ? example : JSON.stringify(example));
        body='*'+supplierFields[s.supplierBlock][s.supplierField]+'*\n\n'+supplierFieldHelp(s.supplierBlock,s.supplierField)+
          '\n\nKirim nilainya di chat ini. Gunakan - untuk menghapus isian opsional.'+shown;
        if (s.supplierField==='path' && s.supplierBlock==='status') {
          choices([{type:'supplierStatusPath',label:'Pakai ID order supplier'},{type:'supplierStatusPath',reference:true,label:'Pakai referensi Mazy'}]);
        }
      } else body='Kirim objek JSON untuk blok '+supplierBlocks[s.supplierBlock].label+'.\n\n'+supplierJSON(supplierBlocks[s.supplierBlock].example);
    } else if (s.screen === 'supplierProfileInput') {
      path += ' › Pengaturan › Profil Supplier';
      body='Kirim JSON profil supplier langsung di chat ini. Pilih Contoh JSON lengkap untuk menyalin formatnya, lalu sesuaikan endpoint, nama field, dan API key.';
      choices([{type:'supplierExample',label:'Contoh JSON lengkap',buttonOnly:true},{type:'supplierGuide',label:'Panduan setup',buttonOnly:true}]);
    } else if (s.screen === 'supplierItems') {
      path += ' › Katalog › Pilih Barang Supplier';
      body='Pilih barang supplier. Harga yang tampil adalah modal untuk 1 unit, termasuk biaya supplier jika ada.';
      try {
        const items=await this.api.suppliers.catalogOptions(s.supplierId);
        choices(items.slice(0,80).map(item=>{
          const price=item.cost==null?'Harga belum tersedia':money(item.cost);
          const name=Array.from(item.name);
          const buttonName=name.length>24 ? name.slice(0,23).join('')+'…' : item.name;
          return {type:'supplierItem',id:item.sku,label:item.name+'\nModal 1 unit: '+price,buttonText:buttonName+' · '+price};
        }));
        if (items.length>80) body+=' Menampilkan 80 varian pertama. Gunakan Masukkan kode varian untuk barang lain.';
        if (!items.length) body='Katalog supplier kosong.';
      } catch { body='Katalog supplier belum bisa diambil. Coba kembali nanti atau masukkan kode varian.'; }
      choices([{type:'supplierItem',label:'Masukkan kode varian',buttonOnly:true}]);
    } else if (s.screen === 'supplierLinkInput') {
      path += ' › Katalog › Hubungkan Barang Supplier';
      if (s.supplierSku) {
        let item;
        try { item=(await this.api.suppliers.catalogOptions(s.supplierId)).find(item=>item.sku===s.supplierSku); }
        catch { /* A transient catalog error must not expose the raw SKU. */ }
        body=(item?.name || 'Barang supplier dipilih')+'\nModal 1 unit: '+(item?.cost==null?'Belum tersedia':money(item.cost))+
          '\n\nKirim untung per unit dalam rupiah. Contoh 5000.';
      } else {
        body='Kirim kode varian supplier di baris pertama dan untung per unit dalam rupiah di baris kedua.';
      }
    } else if (s.screen === 'supplierMarkupInput') {
      path += ' › Katalog › Ubah Keuntungan';
      body='Kirim untung per unit dalam rupiah. Contoh 5000. Harga jual akan mengikuti modal supplier dan biaya, ditambah untung ini.';
    } else if (s.screen === 'confirmDelete') {
      path += ' › Konfirmasi hapus';
      body = s.deletion.summary + '\n\nPenghapusan permanen. Lanjutkan?';
      choices([{type:'confirmDelete',label:'Ya, hapus permanen'}]);
    } else if(s.screen==='catalogIcon'){
      path+=' › Katalog › Ikon';
      body='Kirim nama ikon dari Dashboard Icons.\nContoh: google-gemini, openai, lobehub:muse. Link ikon dashboardicons.com juga diterima\n\nIkon sekarang: '+(this.local.authGet('catalog-icon:'+s.categoryId)||'Banner default')+'\n\nKirim - untuk memakai banner default.';
    } else if (s.screen === 'addCategory') {
      path += ' › Katalog › Tambah katalog';
      body = 'Ketik nama katalog baru.\nContoh: CANVA PRO\n\nMaksimal 80 karakter. Varian ditambahkan setelah katalog disimpan.';
    } else if (s.screen === 'renameCategory') {
      path += ' › Katalog › Ubah nama';
      body = `Nama sekarang: ${s.pending.oldName}\n\nKetik nama baru (1–80 karakter).`;
    } else if (s.screen === 'input') {
      path += s.orderId ? ' › Pesanan › Alasan' : ' › Katalog › Ubah varian';
      body = s.pending?.field==='delivery_template' ? 'Kirim Pesan Penyerahan untuk varian supplier ini (maksimal 2000 karakter).\n\n{item}: barang otomatis dimasukkan ke file .txt; tidak muncul di caption.\n{produk}: nama produk.\n{varian}: nama varian.\n{id_pesanan}: ID pesanan.\n\nGunakan {item} maksimal satu kali. Placeholder {item} boleh dihilangkan. Pesan ini menjadi caption file barang. Kirim - untuk kembali ke pesan bawaan.\n\nContoh:\n{item}\n\nTerima kasih sudah membeli {produk}! Hubungi admin jika ada kendala.' : s.orderId ? `${actionLabels[s.pending.action]}\nOrder: ${s.orderId}\n\nKetik alasan (1–2000 karakter).` : s.pending.field === 'price' ? 'Ketik harga baru dalam rupiah, angka saja.\nContoh: 90000' : `Ketik ${s.pending.field === 'name' ? 'nama baru (maksimal 120 karakter)' : 'deskripsi baru (maksimal 2000 karakter)'}.`;
    } else if (s.screen === 'add') {
      path += ' › Katalog › Tambah varian';
      body = { name: 'Langkah 1/3\nKetik nama varian (maksimal 120 karakter).', price: `Langkah 2/3\nNama: ${s.draft.name}\n\nKetik harga dalam rupiah, angka saja.`, terms: `Langkah 3/3\n${s.draft.name} · ${money(s.draft.price)}\n\nKetik deskripsi (maksimal 2000 karakter).` }[s.step];
    } else if (s.screen.startsWith('promotion')) {
      path += ' › Katalog › Promosikan katalog';
      let draft;
      try { draft=this.promotions.get(s.promotionId,ctx.owner.buyer); }
      catch(error){return this.show(ctx,{screen:'variants',categoryId:s.categoryId,back:{screen:'categories'}},error.message);}
      if(draft.sent)return this.show(ctx,{screen:'variants',categoryId:draft.categoryId,back:{screen:'categories'}},'Promosi ini sudah masuk antrean.');
      if(s.screen==='promotionImage')body='Kirim gambar untuk promosi ini sebagai foto, maksimal 5 MB. Caption foto tidak digunakan.';
      else if(s.screen==='promotionDescription') {
        body='Ketik deskripsi tambahan maksimal 500 karakter. Teks akan ditampilkan di bawah daftar varian, atau pilih Lewati.';
        choices([{type:'skipPromotionDescription',label:'Lewati'}]);
      } else {
        body='Pratinjau ditampilkan pada foto. Pilih tujuan pengiriman.';
        choices([{type:'sendPromotion',previewKey:draft.previewKey,destination:'channel',label:'Kirim ke saluran'},{type:'sendPromotion',previewKey:draft.previewKey,destination:'buyers',label:'Broadcast pelanggan'},{type:'sendPromotion',previewKey:draft.previewKey,destination:'both',label:'Kirim ke keduanya'}]);
      }
    } else if (s.screen === 'system') {
      path += ' › Pengaturan › Status Bot & Pengiriman';
      await this.api.adminSummary();
      const runtime = this.runtime();
      const counts = this.local.outboxSummary();
      body = `Telegram: ${runtime.telegram ? 'Terhubung' : 'Belum terhubung'}\nD1: Terjangkau\nAntrean keluar: ${counts.pending}\nHasil kirim meragukan: ${counts.uncertain}\n\n${choices([{ type: 'go', screen: 'uncertain', label: 'Periksa pengiriman meragukan' }, { type: 'refresh', label: 'Perbarui status' }])}`;
    } else if (s.screen === 'uncertain') {
      path += ' › Pengiriman › Perlu diperiksa';
      const jobs = this.local.uncertain();
      list(jobs, job => `${phone(job.jid)}\n${date(new Date(job.created).toISOString())}`, 'retry');
      body = jobs.length ? 'Memilih pesan langsung mengirim ulang. Pesan sebelumnya mungkin sudah sampai; periksa chat tujuan dulu.' : 'Tidak ada pengiriman meragukan.';
    }
    if (body === undefined) return this.show(ctx, { screen: 'home' });
    const input = formScreens.has(s.screen);
    {
      if (s.screen !== 'home') menu.push({ type: 'back', label: 'Kembali' }, { type: 'home', label: 'Beranda' });
    }
    s.options = Object.fromEntries(menu.map((option, index) => [String(index + 1), option]));
    await ctx.save(s);
    const banner = !s.screen.startsWith('promotion') && s.screen !== 'giveawayDetail';
    const card = ctx.message.menuCard;
    await this.menus.create(ctx.message.jid,{
      edit:card?.kind==='rich' || (banner ? card?.assetKey==='menu-banner' : card?.kind==='text') ? card : undefined,
      banner,
      page:ctx.message.navigationPage,buyer:ctx.owner.buyer,route:'admin',
      urlLabel:s.screen==='aiSettings'?'Buka Bot AI':undefined,
      keepLinks:s.screen==='giveawayDetail' || s.screen==='testimonials' || s.screen.startsWith('social') ||
        s.screen==='confirmDelete' && s.deletion?.option.type==='deleteSocial',
      token:s.token,view:menuView(s),options:menu,
      question:screen(path,body.trim(),{root:s.screen==='home',notice,input,compact:true}),
    });
  }

  async select(ctx, option, event) {
    if (option.type==='createOpenGiveaway') return this.createGiveaway(ctx,null,event,option.variantId);
    if (option.type==='revokeGiveaway') {
      const gift=await this.api.revokeGiveaway(option.giveawayId);
      return this.show(ctx,{screen:'giveawayDetail',giveawayId:gift.id,back:{screen:'giveaways',back:{screen:'home'}}},
        gift.state==='revoked' ? 'Link Giveaway sudah dicabut.' : 'Link sudah diklaim atau kedaluwarsa.');
    }
    const s = ctx.state;
    if (option.type==='supplierGuide') return this.show(ctx,child(s,{screen:'supplierGuide'}));
    if (option.type==='supplierGuideTopic') return this.transport.send(ctx.message.jid,{
      standardMarkdown:true,
      text:option.id==='steps' ? supplierGuide : supplierHelpTopics[option.id].text,
    });
    if (option.type==='supplierExample') return this.transport.send(ctx.message.jid,{
      standardMarkdown:true,
      text:'*Contoh profil supplier*\n\nSalin blok JSON di bawah, sesuaikan dengan dokumentasi API supplier, lalu kirim JSON yang sudah diedit di chat ini. Domain dan API key di contoh hanya untuk menunjukkan format.\n\n'+supplierJSON(supplierExampleProfile),
    });
    if (option.type==='supplierDetail') return this.show(ctx,child(s,{screen:'supplierDetail',supplierId:option.id}));
    if(option.type==='supplierAiReview')return this.show(ctx,child(s,{screen:'supplierAiReview',supplierId:option.id}));
    if(['supplierAiOpen','supplierAiJson'].includes(option.type)){
      const proposal=this.local.authGet(supplierProposalKey(ctx.owner.buyer));
      if(proposal?.id!==s.supplierId)return this.show(ctx,s.back,'Draf sudah berubah.');
      if(option.type==='supplierAiJson'){
        const profile=JSON.stringify(proposal.profile,null,2);
        for(const part of profile.match(/[\s\S]{1,2900}/g))await this.transport.send(ctx.message.jid,{standardMarkdown:true,text:'```json\n'+part+'\n```'});
        return;
      }
      try { this.supplierWorkflow.get(ctx.owner.buyer,proposal.id); }
      catch {
        const current=proposal.supplierId ? await this.api.suppliers.get(proposal.supplierId) : null;
        if(proposal.supplierId && current?.revision!==proposal.revision)return this.show(ctx,s.back,'Profil supplier sudah berubah. Minta Mazy Agent membuat draf baru.');
        const previous=current && this.api.suppliers.decode(current);
        const apiKey=previous?.baseUrl===proposal.profile.baseUrl ? previous.apiKey : '';
        this.supplierWorkflow.begin(ctx.owner.buyer,{...proposal.profile,apiKey},proposal.id,proposal.revision,true,proposal.supplierId);
      }
      return this.show(ctx,child(s,{screen:'supplierWorkflow',supplierId:proposal.id}));
    }
    if(option.type==='supplierAiKey')return this.show(ctx,child(s,{screen:'supplierBlockInput',supplierId:s.supplierId,supplierBlock:'connection',supplierField:'apiKey'}));
    if (option.type==='supplierCustom') {
      const row=s.supplierId ? await this.api.suppliers.get(s.supplierId) : null;
      const draft=this.supplierWorkflow.begin(ctx.owner.buyer,row ? this.api.suppliers.decode(row) : {},row?.id,row?.revision);
      return this.show(ctx,child(s,{screen:'supplierWorkflow',supplierId:draft.id}));
    }
    if (option.type==='supplierEditBlock') return this.show(ctx,child(s,{screen:'supplierBlock',supplierId:s.supplierId,supplierBlock:option.id}));
    if (['supplierEditField','supplierEditBlockJSON'].includes(option.type)) {
      return this.show(ctx,child(s,{screen:'supplierBlockInput',supplierId:s.supplierId,supplierBlock:s.supplierBlock,supplierField:option.id}));
    }
    if (option.type==='supplierRequests') return this.show(ctx,child(s,{screen:'supplierRequests',supplierId:s.supplierId,supplierBlock:s.supplierBlock}));
    if (option.type==='supplierRequestDetail' || option.type==='supplierRequestEdit') {
      const screen=option.type==='supplierRequestDetail'?'supplierRequestDetail':'supplierRequestInput';
      return this.show(ctx,child(s,{screen,supplierId:s.supplierId,supplierBlock:s.supplierBlock,supplierRequestIndex:option.id}));
    }
    if (option.type==='supplierRequestMove') {
      try {
        this.supplierWorkflow.editRequest(ctx.owner.buyer,s.supplierId,s.supplierBlock,s.supplierRequestIndex,option.id);
        return this.show(ctx,s.back,'Susunan request diperbarui di draft.');
      } catch(error) {return this.show(ctx,location(s),error.message);}
    }
    if (option.type==='supplierStatusPath' && s.screen==='supplierBlockInput' && s.supplierBlock==='status' && s.supplierField==='path') {
      const placeholder=option.reference ? '{{reference}}' : '{{providerId}}';
      return this.show(ctx,location(s),'Masukkan path status supplier dengan '+placeholder+' pada posisi ID. Contoh /orders/'+placeholder);
    }
    if (option.type==='supplierTest') {
      try {
        const profile=option.draft ? this.supplierWorkflow.configured(ctx.owner.buyer,s.supplierId) :
          this.api.suppliers.decode(await this.api.suppliers.get(s.supplierId));
        const draft=option.draft && this.supplierWorkflow.get(ctx.owner.buyer,s.supplierId);
        if(draft?.ai){
          if(!profile.apiKey && (profile.authHeader || JSON.stringify(profile).includes('{{apiKey}}'))){
            return this.show(ctx,location(s),'Isi API key sebelum memulai tes.');
          }
          const proposal=this.local.authGet(supplierProposalKey(ctx.owner.buyer));
          if(proposal?.id!==s.supplierId)return this.show(ctx,s.back,'Draf sudah diganti. Buka menu Supplier API.');
          validateSupplierDraft({profile:{...profile,apiKey:''},sources:proposal.sources});
        }
        const {balance,count,samples}=await this.api.suppliers.testProfile(profile,true);
        if(draft?.ai)this.supplierWorkflow.markTested(ctx.owner.buyer,s.supplierId,profile);
        const examples=(samples || []).map(item=>literal(item.name)+' · '+money(item.price)+' · Stok '+item.stock);
        return this.show(ctx,location(s),[`Tes berhasil. Saldo deposit ${money(balance)}. Katalog memuat ${count} varian.`,...examples].join('\n'));
      } catch(error) {
        return this.show(ctx,location(s),['SUPPLIER_CONFIG','SUPPLIER_DOC'].includes(error.code)?error.message:'Tes gagal. Periksa API key, endpoint, dan pemetaan respons.');
      }
    }
    if (option.type==='supplierSave') {
      try {
        const {revision,ai,tested,supplierId=s.supplierId}=this.supplierWorkflow.get(ctx.owner.buyer,s.supplierId);
        const proposalKey=supplierProposalKey(ctx.owner.buyer);
        if(ai && (!tested || this.local.authGet(proposalKey)?.id!==s.supplierId))return this.show(ctx,location(s),'Uji draf terbaru sebelum mengaktifkan.');
        const profile=this.supplierWorkflow.configured(ctx.owner.buyer,s.supplierId);
        await this.api.suppliers.save(supplierId,JSON.stringify(profile),revision);
        this.supplierWorkflow.clear(ctx.owner.buyer,s.supplierId);
        if(ai)this.local.authSet(proposalKey,null);
        return this.show(ctx,{screen:'supplierDetail',supplierId,back:{screen:'suppliers',back:{screen:'settings'}}},'Profil supplier aktif.');
      } catch(error) {
        return this.show(ctx,location(s),error.code==='SUPPLIER_CONFIG'?error.message:'Profil belum berhasil disimpan.');
      }
    }
    if (option.type==='supplierProfileForm') return this.show(ctx,child(s,{screen:'supplierProfileInput',supplierId:s.supplierId || randomUUID(),supplierRevision:s.supplierRevision}));
    if (option.type==='supplierBalance') {
      try {
        const {balance,reserved,available}=await this.api.suppliers.viewBalance(s.supplierId);
        return this.show(ctx,location(s),`Saldo deposit ${money(balance)}\nDicadangkan ${money(reserved)}\nTersedia ${money(available)}`);
      } catch { return this.show(ctx,location(s),'Saldo belum dapat diperiksa. Cek endpoint, autentikasi, dan pemetaan respons.'); }
    }
    if (option.type==='supplierPicker') return this.show(ctx,child(s,{screen:'supplierPicker',variantId:s.variantId,categoryId:s.categoryId,version:s.version}));
    if (option.type==='supplierSku') return this.show(ctx,child(s,{screen:'supplierItems',supplierId:option.id,variantId:s.variantId,categoryId:s.categoryId,version:s.version}));
    if (option.type==='supplierItem') return this.show(ctx,child(s,{screen:'supplierLinkInput',supplierId:s.supplierId,supplierSku:option.id,variantId:s.variantId,categoryId:s.categoryId,version:s.version}));
    if (option.type==='supplierMarkup') return this.show(ctx,child(s,{screen:'supplierMarkupInput',variantId:s.variantId,categoryId:s.categoryId,version:s.version}));
    if (option.type==='supplierUnlink') {
      try { await this.api.suppliers.link(s.variantId,s.version,null,null,null); }
      catch(error) { return this.show(ctx,location(s),error.message); }
      return this.show(ctx,location(s),'Sumber supplier dilepas. Varian ditandai kosong sampai kamu mengaktifkannya kembali.');
    }
    if(option.type==='discardAiDraft' && this.ai){
      this.ai.discardSettingsDraft();
      return this.show(ctx,{screen:'aiSettings',back:{screen:'home'}},'Perubahan tertunda dibuang.');
    }
    if(option.type==='toggleAutoGoPay'){
      try{await this.transport.autoPayment.setEnabled(option.enabled===true);}catch(error){return this.show(ctx,{screen:'paymentSettings',back:{screen:'home'}},error.message);}
      return this.show(ctx,{screen:'paymentSettings',back:{screen:'home'}},'Pengaturan tersimpan.');
    }
    if (option.type==='promoteCategory') {
      try { await this.promotions.content({categoryId:s.categoryId,description:''}); }
      catch(error){return this.show(ctx,location(s),error.message);}
      const draft=this.promotions.begin(s.categoryId,ctx.owner.buyer);
      return this.show(ctx,child(s,{screen:'promotionImage',categoryId:s.categoryId,promotionId:draft.id}));
    }
    if (s.promotionId && ['back','home'].includes(option.type)) {
      try{this.promotions.cancel(s.promotionId,ctx.owner.buyer);}catch{}
      return this.show(ctx,option.type==='home'?{screen:'home'}:{screen:'variants',categoryId:s.categoryId,back:{screen:'categories'}});
    }
    if(option.type==='skipPromotionDescription')return this.promotionPreview(ctx);
    if(option.type==='sendPromotion') {
      try {
        const result=await this.promotions.send(s.promotionId,ctx.owner.buyer,option.destination,()=>this.recipients(),option.previewKey);
        if(result.changed)return this.promotionPreview(ctx,'Data katalog berubah. Periksa pratinjau terbaru dan pilih tujuan kembali.');
        return this.show(ctx,{screen:'variants',categoryId:s.categoryId,back:{screen:'categories'}},result.repeated?'Promosi ini sudah masuk antrean.':'Promosi untuk ' + result.count + ' tujuan masuk antrean.');
      } catch(error) {return this.show(ctx,location(s),error.message);}
    }
    if (option.type==='selectMainChannel') {
      try { await this.testimonials.setMain(option.id); }
      catch(error) { return this.show(ctx,location(s),error.message); }
      return this.show(ctx,{screen:'testimonials',back:{screen:'home'}},'Channel Utama tersimpan untuk testimoni dan promosi.');
    }
    if (option.type==='removeRequiredChat') {
      const settings = this.testimonials.settings();
      const target = settings.targets.find(item=>item.id===option.id);
      const view = {screen:'requiredChats',back:{screen:'testimonials',back:{screen:'home'}}};
      if (!target) return this.show(ctx,view,'Tujuan sudah dihapus.');
      if (!option.confirmed) {
        const summary = 'Hapus '+target.name+' dari daftar wajib gabung?'+
          (target.id===settings.channelId ? '\nPilihan Channel Utama akan dikosongkan dan autotesti dinonaktifkan.' : '');
        return this.show(ctx,child(s,{screen:'confirmDelete',deletion:{option,origin:menuView(s),summary}}));
      }
      this.testimonials.removeTarget(option.id);
      return this.show(ctx,view,'Tujuan dihapus dari daftar wajib gabung.');
    }
    if (option.type === 'confirmDelete') {
      ctx.state = s.deletion.origin;
      return this.select(ctx, {...s.deletion.option, confirmed:true, items:s.deletion.items}, event);
    }
    if (option.type === 'socialLink') return this.show(ctx, child(s, {screen:'socialLink',socialId:option.id}));
    if (option.type === 'deleteSocial') {
      const link = this.socialLinks.list().find(link => link.id === s.socialId);
      if (!link || link.version !== s.linkVersion) return this.show(ctx, {screen:'socialLinks',back:{screen:'home'}}, 'Link sudah berubah atau dihapus.');
      if (!option.confirmed) return this.show(ctx, child(s, {screen:'confirmDelete',deletion:{option,origin:menuView(s),summary:'Hapus link: ' + link.title + '\n' + link.url}}));
      this.socialLinks.remove(link.id, s.linkVersion);
      return this.show(ctx, {screen:'socialLinks',back:{screen:'home'}}, 'Link dihapus.');
    }
    if (!option.confirmed && (['deleteCategory','deleteStock','deleteAllStock'].includes(option.type) || option.type === 'variantAction' && option.id === 'delete')) {
      let summary, items;
      if (option.type === 'deleteCategory') {
        const catalog = await this.api.catalog(), category = catalog.categories.find(c => c.id === s.categoryId);
        if (!category || category.version !== s.categoryVersion) return this.show(ctx, location(s), 'Katalog berubah. Pilih ulang tindakan.');
        summary = 'Hapus katalog: ' + category.name + '\nSeluruh varian di dalamnya ikut dihapus. Riwayat pesanan tetap tersimpan.';
      } else if (option.type === 'deleteStock') {
        const item = await this.api.stockItem(s.stockId);
        if (item.state !== 'available' || item.version !== s.version) return this.show(ctx, location(s), 'Stok berubah atau sudah dialokasikan.');
        summary = 'Hapus satu stok tersedia dari varian ini.';
      } else {
        const variant = (await this.api.catalog()).variants.find(v => v.id === s.variantId);
        if (!variant || variant.version !== s.version) return this.show(ctx, location(s), 'Varian berubah. Pilih ulang tindakan.');
        if (option.type === 'deleteAllStock') {
          if (variant.delivery_mode !== 'auto') return this.show(ctx, location(s), 'Penghapusan stok hanya untuk varian otomatis.');
          items = (await this.api.stock(variant.id)).items.map(({id,version}) => ({id,version}));
          if (!items.length) return this.show(ctx, location(s), 'Tidak ada stok tersedia untuk dihapus.');
          summary = 'Varian: ' + variant.name + '\nHapus ' + items.length + ' stok tersedia.\nStok Dipesan dan Terjual tetap disimpan.';
        } else summary = 'Hapus varian: ' + variant.name + '\nRiwayat pesanan tetap tersimpan.';
      }
      return this.show(ctx, child(s, {screen:'confirmDelete',deletion:{option,origin:menuView(s),summary,...(items ? {items} : {})}}));
    }
    if (option.type === 'deleteAllStock') {
      const result = await this.api.changeStock('all', {mode:'delete_all',variantId:s.variantId,items:option.items});
      return this.show(ctx, location(s), '' + result.deleted + ' stok tersedia dihapus permanen.');
    }
    if (option.type === 'back') return this.show(ctx, s.back || { screen: 'home' });
    if (option.type === 'home') return this.show(ctx, { screen: 'home' });
    if (option.type === 'go') {
      const { type, label, buttonText, ...next } = option;
      return this.show(ctx, child(s, next));
    }
    if(option.type==='stockList')return this.show(ctx,child(s,{screen:'stockList',variantId:s.variantId}));
    if(option.type==='stockItem')return this.show(ctx,child(s,{screen:'stockItem',stockId:option.id,variantId:s.variantId}));
    if(option.type==='orderStock')return this.show(ctx,child(s,{screen:'orderStock',orderId:s.orderId}));
    if(option.type==='addStock')return this.show(ctx,child(s,{screen:'stockAdd',variantId:s.variantId,batch:Boolean(option.batch)}));
    if(option.type==='editStock' || option.type==='deleteStock') {
      const item=await this.api.stockItem(s.stockId);
      if(item.state!=='available' || item.version!==s.version)return this.show(ctx,location(s),'Stok berubah atau sudah dialokasikan.');
      if(option.type==='editStock')return this.show(ctx,child(s,{screen:'stockEdit',stockId:item.id,variantId:item.variant_id,version:item.version}));
      await this.api.changeStock(item.id,{mode:'delete',expectedVersion:item.version});
      return this.show(ctx,{screen:'stockList',variantId:item.variant_id,back:{screen:'variant',variantId:item.variant_id}},'Stok dihapus permanen.');
    }
    if (option.type === 'refresh') return this.show(ctx, location(s));
    if (option.type === 'toggleTestimonial') {
      try { await this.testimonials.setEnabled(option.enabled ?? !this.testimonials.settings().enabled); }
      catch (error) { return this.show(ctx, location(s), error.message); }
      return this.show(ctx, location(s));
    }
    if (option.type === 'newBroadcast') return this.show(ctx, child(s, { screen: 'broadcastInput', draft: { key: randomUUID() } }));
    if (option.type === 'cancelBroadcast') return this.apply(ctx, child(s, { pending: { kind: 'cancelBroadcast' } }));
    if (option.type === 'order') return this.show(ctx, child(s, { screen: 'order', orderId: option.id }));
    if(option.type==='catalogGroup')return this.show(ctx,child(s,{screen:'catalogGroup',groupId:option.id}));
    if(option.type==='addCatalogGroup')return this.show(ctx,child(s,{screen:'catalogGroupInput',draft:{key:event+':catalog-group'}}));
    if(option.type==='editCatalogGroup')return this.show(ctx,child(s,{screen:'catalogGroupInput',groupId:s.groupId,groupVersion:s.groupVersion}));
    if(option.type==='deleteCatalogGroup'){
      if(!option.confirmed)return this.show(ctx,child(s,{screen:'confirmDelete',deletion:{
        option,origin:menuView(s),summary:'Hapus grup ini? Katalog di dalamnya kembali ke halaman utama.',
      }}));
      try {await this.api.catalogGroupAction(s.groupId,{mode:'delete',expectedVersion:s.groupVersion});}
      catch(error){if(error.status===409)return this.show(ctx,{screen:'categories'},error.message);throw error;}
      return this.show(ctx,{screen:'categories',back:{screen:'home'}},'Grup dihapus. Katalognya dipindah ke halaman utama.');
    }
    if(option.type==='pickCatalogGroup')return this.show(ctx,child(s,{screen:'catalogGroupPicker',categoryId:s.categoryId,categoryVersion:s.categoryVersion}));
    if(option.type==='assignCatalogGroup'){
      try {
        await this.api.categoryAction(s.categoryId,{mode:'group',groupId:option.id,expectedVersion:s.categoryVersion});
      } catch(error){
        if(error.status===409)return this.show(ctx,s.back,error.message);
        throw error;
      }
      const back={screen:'categories',back:{screen:'home'}};
      return this.show(ctx,{screen:'variants',categoryId:s.categoryId,back:option.id===null?back:{screen:'catalogGroup',groupId:option.id,back}},'Grup katalog diperbarui.');
    }
    if(option.type==='setCatalogIcon')return this.show(ctx,child(ctx.state,{screen:'catalogIcon',categoryId:ctx.state.categoryId}));
    if (option.type === 'category') return this.show(ctx, child(s, { screen: 'variants', categoryId: option.id }));
    if (option.type === 'addCategory') return this.show(ctx, child(s, { screen: 'addCategory', draft: { key: `${event}:category` } }));
    if (option.type === 'renameCategory' || option.type === 'deleteCategory') {
      const category = (await this.api.catalog()).categories.find(c => c.id === s.categoryId);
      if (!category) return this.show(ctx, { screen: 'categories' }, 'Katalog sudah dihapus.');
      if (category.version !== s.categoryVersion) return this.show(ctx, location(s), 'Katalog berubah. Pilih tindakan lagi.');
      const pending = { kind: 'categoryEdit', mode: option.type === 'renameCategory' ? 'rename' : 'delete', version: category.version, oldName: category.name };
      const next = child(s, { screen: 'renameCategory', categoryId: category.id, pending });
      return option.type === 'renameCategory' ? this.show(ctx, next) : this.apply(ctx, next);
    }
    if (option.type === 'variant') return this.show(ctx, child(s, { screen: 'variant', categoryId: s.categoryId, variantId: option.id }));
    if (option.type === 'orderAction') {
      const order = await this.api.order(s.orderId);
      if(!order.buyer.startsWith('tg:'))return this.show(ctx,location(s),'Riwayat WhatsApp hanya dapat dibaca.');
      if (option.id === 'contact') return this.contact(ctx,order);
      if (order.version !== s.version) return this.show(ctx, location(s), 'Order berubah. Pilih lagi dari detail terbaru.');
      if (!orderActions(order).some(a => a.id === option.id)) return this.show(ctx, location(s), 'Tindakan tidak lagi tersedia.');
      if (option.id === 'post') return this.postTestimonial(ctx, order, true);
      const pending = { kind: 'order', action: option.id, version: order.version, key: `${event}:order:${option.id}` };
      const next = child(s, { screen: 'input', orderId: order.id, pending });
      return requiresReason(option.id) ? this.show(ctx, next) : this.apply(ctx, next);
    }
    if (option.type === 'edit' || option.type === 'variantAction') {
      const v = (await this.api.catalog()).variants.find(row => row.id === s.variantId);
      if (!v || v.version !== s.version) return this.show(ctx, location(s), 'Varian berubah. Pilih lagi dari detail terbaru.');
      const pending = { kind: 'variant', field: option.id, ready: option.ready, deliveryMode: option.deliveryMode, version: v.version, label: option.label };
      const next = child(s, { screen: 'input', categoryId: s.categoryId, variantId: v.id, pending });
      return option.type === 'edit' ? this.show(ctx, next) : this.apply(ctx, next);
    }
    if (option.type === 'addVariant') return this.show(ctx, child(s, { screen: 'add', step: 'name', categoryId: s.categoryId, draft: { id: `v-${randomUUID().replaceAll('-','').slice(0,16)}`, categoryId: s.categoryId } }));
    if (option.type === 'retry') {
      const job = this.local.uncertainById(option.id);
      if (!job) return this.show(ctx, location(s), 'Pesan tidak lagi berada dalam daftar ini.');
      return this.apply(ctx, child(s, { pending: { kind: 'retry', ...job } }));
    }
  }

  async promotionInput(ctx,text) {
    const s=ctx.state;
    try {
      const draft=this.promotions.get(s.promotionId,ctx.owner.buyer);
      if(draft.sent)throw new Error('Promosi ini sudah dikirim. Buat promosi baru.');
      if(s.screen==='promotionImage') {
        if(!ctx.message.image || ctx.message.document)throw new Error('Kirim gambar sebagai foto, maksimal 5 MB.');
        const image=await ctx.message.image();
        this.promotions.save({...draft,image,step:'description'});
        return this.show(ctx,{...location(s),screen:'promotionDescription'});
      }
      if(ctx.message.image || ctx.message.document || !text || text.length>500)throw new Error('Ketik deskripsi 1–500 karakter atau pilih Lewati.');
      this.promotions.save({...draft,description:text});
      return this.promotionPreview(ctx);
    }catch(error){return this.show(ctx,location(s),error.message);}
  }

  async promotionPreview(ctx,notice='') {
    try {
      await this.promotions.preview(ctx.state.promotionId,ctx.owner.buyer);
      return this.show(ctx,{...location(ctx.state),screen:'promotionPreview'},notice);
    }catch(error){return this.show(ctx,location(ctx.state),error.message);}
  }

  async socialInput(ctx, text) {
    const s = ctx.state;
    try {
      if (!s.socialId && s.socialField !== 'url') {
        return this.show(ctx, {...location(s),socialField:'url',draft:{...s.draft,title:this.socialLinks.title(text)}});
      }
      const current = s.socialId && this.socialLinks.list().find(link => link.id === s.socialId);
      if (s.socialId && (!current || current.version !== s.linkVersion)) return this.show(ctx,{screen:'socialLinks',back:{screen:'home'}},'Link sudah berubah atau dihapus.');
      const entry = current ? this.socialLinks.save({...current,[s.socialField]:text}) : this.socialLinks.save({...s.draft,url:text});
      return this.show(ctx,{screen:'socialLink',socialId:entry.id,back:{screen:'socialLinks',back:{screen:'home'}}},'Link tersimpan.');
    } catch (error) { return this.show(ctx, location(s), error.message); }
  }

  async stockInput(ctx,text,event) {
    const s=ctx.state;
    try {
      if(ctx.message.document) {
        if(s.screen!=='stockAdd' || !s.batch)return this.show(ctx,s,'File hanya diterima pada Tambah stok batch.');
        text=await ctx.message.document();
      }
      const values=parseStock(text,s.screen==='stockAdd' && s.batch);
      if(s.screen==='stockEdit') {
        await this.api.changeStock(s.stockId,{mode:'edit',expectedVersion:s.version,payload:encryptStock(values[0],this.dataKey)});
        return this.show(ctx,{screen:'stockItem',stockId:s.stockId,variantId:s.variantId,back:{screen:'stockList',variantId:s.variantId}},'Stok diperbarui.');
      }
      const result=await this.api.addStock({key:event,variantId:s.variantId,items:values.map(value=>encryptStock(value,this.dataKey))});
      const variant=(await this.api.catalog()).variants.find(v=>v.id===s.variantId);
      return this.show(ctx,{screen:'variant',variantId:s.variantId,categoryId:variant.category_id,back:{screen:'variants',categoryId:variant.category_id}},''+result.added+' stok ditambahkan. Stok tersedia: '+variant.stock_available+'.');
    } catch(error) {
      if(error.status && error.status!==400 && error.status!==409)throw error;
      if(error.status===409)return this.show(ctx,{screen:'stockList',variantId:s.variantId,back:{screen:'variant',variantId:s.variantId}},error.message);
      return this.show(ctx,s,error.status===400 || !error.code ? error.message : 'Stok belum berhasil disimpan.');
    }
  }

  async categoryInput(ctx, text) {
    const name = text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleUpperCase('id-ID');
    if (!name || name.length > 80) return this.show(ctx, ctx.state, 'Nama katalog wajib 1–80 karakter.');
    return this.apply(ctx, child(ctx.state, { pending: { kind: 'category', name, key: ctx.state.draft.key } }));
  }

  async createGiveaway(ctx,recipient,event,variantId=ctx.state.variantId) {
    const gift=await this.api.createGiveaway({key:event+':giveaway',variantId,recipient});
    return this.show(ctx,{screen:'giveawayDetail',giveawayId:gift.id,back:{screen:'giveaways',back:{screen:'home'}}},'Link Giveaway berhasil dibuat.');
  }

  async renameCategoryInput(ctx, text) {
    const name = text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleUpperCase('id-ID');
    if (!name || name.length > 80) return this.show(ctx, ctx.state, 'Nama katalog wajib 1–80 karakter.');
    return this.apply(ctx, child(ctx.state, { categoryId: ctx.state.categoryId, pending: { ...ctx.state.pending, name } }));
  }

  async input(ctx, text) {
    const s = ctx.state;
    const pending = { ...s.pending };
    if (s.orderId) {
      if (!text || text.length > 2000) return this.show(ctx, s, 'Alasan wajib 1–2000 karakter.');
      pending.reason = text;
    } else if (pending.field === 'price') {
      if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 9999999999) return this.show(ctx, s, 'Harga harus angka bulat 1–9999999999.');
      pending.value = Number(text);
    } else {
      if (!text || text.length > (pending.field === 'name' ? 120 : 2000)) return this.show(ctx, s, 'Isian kosong atau terlalu panjang.');
      pending.value = pending.field==='delivery_template' && text==='-' ? '' : text;
    }
    return this.apply(ctx, child(s, { orderId: s.orderId, variantId: s.variantId, categoryId: s.categoryId, pending }));
  }

  async addInput(ctx, text) {
    const s = ctx.state;
    const draft = { ...s.draft };
    if (s.step === 'price') {
      if (!/^\d+$/.test(text) || Number(text) < 1 || Number(text) > 9999999999) return this.show(ctx, s, 'Harga harus angka bulat 1–9999999999.');
      draft.price = Number(text);
    } else {
      if (!text || text.length > (s.step === 'name' ? 120 : 2000)) return this.show(ctx, s, 'Isian kosong atau terlalu panjang.');
      draft[s.step] = text;
    }
    if (s.step === 'terms') return this.apply(ctx, child(s, { categoryId: s.categoryId, pending: { kind: 'add', draft } }));
    return this.show(ctx, child(s, { screen: 'add', categoryId: s.categoryId, step: s.step === 'name' ? 'price' : 'terms', draft }));
  }

  async execute(ctx) {
    const s = ctx.state;
    const pending = s.pending;
    if (pending.kind === 'broadcast') {
      const recipients = await this.recipients();
      this.local.queueBroadcast(pending.key, recipients, pending.text, pending.image);
      return this.show(ctx, { screen: 'broadcast', back: { screen: 'home' } }, recipients.length ? `Broadcast untuk ${recipients.length} pelanggan masuk antrean.` : 'Belum ada pelanggan yang dapat menerima broadcast.');
    }
    if (pending.kind === 'cancelBroadcast') {
      const count = this.local.cancelBroadcast();
      return this.show(ctx, { screen: 'broadcast', back: { screen: 'home' } }, `${count} kiriman broadcast dibatalkan.`);
    }
    if (pending.kind === 'categoryEdit') {
      const category = await this.api.categoryAction(s.categoryId, { mode: pending.mode, expectedVersion: pending.version, name: pending.name });
      if (pending.mode === 'delete') {this.local.authSet('catalog-image:'+category.id,null);this.local.authSet('catalog-icon:'+category.id,null);}
      if (pending.mode === 'delete') return this.show(ctx, { screen: 'categories', back: { screen: 'home' } }, 'Katalog dihapus. Pesanan lama tetap tersimpan.');
      return this.show(ctx, { screen: 'variants', categoryId: category.id, back: { screen: 'categories' } }, 'Nama katalog diperbarui.');
    }
    if (pending.kind === 'category') {
      const category = await this.api.category({ name: pending.name, key: pending.key });
      return this.show(ctx, { screen: 'variants', categoryId: category.id, back: s.back?.back || { screen: 'categories' } }, 'Katalog ditambahkan. Pilih Tambah varian untuk mengisi produk.');
    }
    if (pending.kind === 'order') {
      const before = await this.api.order(s.orderId);
      if (before.version !== pending.version) return this.show(ctx, { screen: 'order', orderId: before.id, back: { screen: 'orders', filter: 'all' } }, 'Order berubah. Pilih ulang tindakan.');
      const updated = await executeOrderAction(this.api, before, pending, this.transport.autoPayment);
      await notifyOrderAction(updated, pending, ctx.send, Boolean(this.transport.support));
      if (pending.action === 'complete') await this.postTestimonial(ctx, updated);
      return this.show(ctx, { screen: 'order', orderId: updated.id, back: { screen: 'orders', filter: 'all' } }, 'Perubahan tersimpan dan pemberitahuan buyer masuk antrean.');
    }
    if (pending.kind === 'add') {
      const v = await this.api.variant({ ...pending.draft, mode: 'add' });
      return this.show(ctx, { screen: 'variant', variantId: v.id, categoryId: v.category_id, back: { screen: 'variants', categoryId: v.category_id } }, 'Varian dibuat dengan status Kosong. Periksa sebelum menandainya Ready.');
    }
    if (pending.kind === 'variant') {
      const v = await this.api.variant({ id: s.variantId, mode: pending.field, expectedVersion: pending.version, ...(pending.field === 'price' ? { price: pending.value } : ['name','terms','delivery_template'].includes(pending.field) ? { value: pending.value } : pending.field === 'ready' ? { ready: pending.ready } : pending.field === 'delivery' ? {deliveryMode:pending.deliveryMode} : {}) });
      if (v.deleted) return this.show(ctx, { screen: 'variants', categoryId: v.category_id, back: { screen: 'categories' } }, 'Varian dihapus permanen. Pesanan lama tetap tersimpan.');
      return this.show(ctx, { screen: 'variant', variantId: v.id, categoryId: v.category_id, back: { screen: 'variants', categoryId: v.category_id } }, 'Perubahan tersimpan.');
    }
    if (pending.kind === 'retry') {
      const job = this.local.uncertainById(pending.id);
      if (!job || job.jid !== pending.jid) return this.show(ctx, { screen: 'uncertain', back: { screen: 'system' } }, 'Pesan sudah berubah atau kedaluwarsa.');
      const retried = this.local.retry(job.id);
      return this.show(ctx, { screen: 'uncertain', back: { screen: 'system' } }, retried ? 'Pesan masuk antrean pengiriman ulang.' : 'Pesan tidak lagi dapat diulang.');
    }
  }

  async recipients() {
    const excluded = new Set([this.transport.config.adminId,'tg:'+this.transport.client?.me?.id]);
    const recipients = new Set();
    let after = '';
    while (true) {
      const page = await this.api.broadcastRecipients(after);
      for (const jid of page.items) if (jid.startsWith('tg:') && !excluded.has(jid)) recipients.add(jid);
      if (!page.hasNext) break;
      after = page.items.at(-1);
    }
    return [...recipients];
  }
}
