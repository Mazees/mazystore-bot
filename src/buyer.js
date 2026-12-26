import { isManualOrder } from './fulfillment.js';
import { catalogEntries } from './catalog-groups.js';
import { needsProof } from './proof.js';
import { SocialLinks } from './social-links.js';
import { available, availability } from './inventory.js';
import { createHash } from 'node:crypto';
import { renderMessage } from './ui.js';
import { claimMessage, helpMessage } from './contact.js';
import { statusLabels, money, orderStatus } from './admin/render.js';
import { paymentDeadline, paymentDeadlineText } from './payment-deadline.js';
import { GiveawayNavigation } from './giveaway.js';
import { hasSupplierMarkup, supplierPrices, listedPrice, listedStock, catalogTableRow } from './catalog-prices.js';

export const labels = statusLabels;
const markUnavailable = (stock,label) => stock>0?label:label.split('\n').map(line=>'~~'+line+'~~').join('\n');
const orderFeeText = fee => fee>0?'\nBiaya pesanan: '+money(fee):'';
const catalogPriceText = price => price==null?'Harga belum tersedia':money(price);
const orderText = o => `ID Pesanan: ${o.id}\nProduk: ${o.product}\nVarian: ${o.variant}\nJumlah: ${o.quantity}\nHarga satuan: ${money(o.unit_price)}${orderFeeText(o.total-o.unit_price*o.quantity)}\nTotal: ${money(o.total)}\nStatus: ${o.status==='processing' ? statusLabels.processing : orderStatus(o)}${o.cancel_requested ? '\nAda permintaan pembatalan.' : ''}`;
const expiredPayment = order => Boolean(order && (order.status==='awaiting_payment' || order.status==='awaiting_proof' && order.payment_method==='manual') && Date.now()>=paymentDeadline(order));

export class BuyerNavigation {
  constructor(api, transport, config, local) { this.local=local; this.socialLinks = new SocialLinks(local); this.menus=transport.menus; this.api = api; this.transport = transport; this.config = config; this.adminUsername = config.adminUsername; this.giveaway=new GiveawayNavigation(api,transport,config); }

  async handle(message) {
    const giftLink=message.text.trim().match(/^\/start\s+giveaway_([a-f0-9]{32})$/);
    if (giftLink) {
      await this.transport.keyboard(message.jid);
      return this.giveaway.open(message,giftLink[1]);
    }
    let sequence = 0;
    const api = this.api;
    const support = this.transport.support;
    const event = message.actionKey || `${message.jid}:${message.id}`;
    const say = (text, jid = message.jid, context = null) => this.transport.text(jid, text, `${event}:${sequence++}`, context);
    const c = message.customer || await api.customer(message.buyer);
    if(message.profile)c.session.profile=message.profile;
    if (c.session.chat !== undefined || c.session.chatOrderId !== undefined) {
      const { chat, chatOrderId, ...state } = c.session;
      await api.session(c.buyer, state);
      c.session = state;
    }
    const text = message.text.trim();
    const command = text.split(/\s+/)[0].toLowerCase();
    const context = { buyer: c.buyer, orderId: c.order?.id || null, role: 'buyer', kind: 'relay', purpose: 'transaction' };
    const notice = value => say(value, this.config.adminId, context);
    const save = async state => { c.session = { ...state, mode:'buyer', ...(c.session.profile ? {profile:c.session.profile} : {}), ...(c.session.admin ? { admin:c.session.admin } : {}), buyerUiVersion: 5 }; await api.session(c.buyer, c.session); };
    const action = (name, extra = {}) => api.action(c.order.id, { action: name, key: `${event}:${name}`, actor: c.buyer, ...extra });
    const info = (value, title = 'MAZY STORE · INFO') => commands(renderMessage(title, [value]), [{label:'Katalog utama',command:'/menu'},{label:'Pesanan saya',command:'/pesanan'},{label:'Hubungi admin',command:'/chat'}]);
    const requestProof = (notice='') => this.transport.requestProof(message.jid,c.order,{notice,sourceCard:message.menuCard});
    const help = () => support ? support.openChat(c.buyer,c.session.profile) : commands(helpMessage(this.adminUsername),[{label:'Katalog utama',command:'/menu'},{label:'Pesanan saya',command:'/pesanan'}]);
    const commands=async(question,entries,orderId=null)=>{
      const retired=c.order?.payment_method==='autogopay' && ['processing','completed','cancelled','refunded','refund_pending'].includes(c.order.status) && (orderId===c.order.id || message.boundOrderId===c.order.id || command==='/sudahbayar' || command==='/batal');
      const oldPhoto=retired && message.boundOrderId===c.order.id && message.menuCard?.kind==='photo' ? message.menuCard : undefined;
      const sent=await this.menus.create(message.jid,{buyer:c.buyer,route:'command',question,options:entries,orderId,version:orderId ? c.order?.version : undefined,view:{stage:c.session.stage,categoryId:c.session.categoryId,variantId:c.session.variantId},...(retired?{banner:false}:{}),edit:retired && message.menuCard?.kind==='photo'?undefined:message.menuCard,page:message.navigationPage});
      if(retired)await this.transport.retirePaymentCards(message.jid,c.order,oldPhoto);
      return sent;
    };
    const paymentMenu = order => {
      const automatic = order.payment_method==='autogopay';
      const instruction = automatic ? 'Scan QRIS dan bayar sesuai nominal. Setelah pembayaran berhasil, pilih Sudah Bayar untuk memeriksa transaksi.'
        : 'Setelah bayar, kirim foto bukti di bot ini.';
      return {buyer:c.buyer,route:'command',banner:false,orderId:order.id,version:order.version,
        question:renderMessage('MAZY STORE · PEMBAYARAN',[orderText(order),paymentDeadlineText(order),instruction]),
        options:[automatic ? {label:'Sudah Bayar',command:'/sudahbayar'} : {label:'Kirim Bukti Pembayaran',command:'/done'},
          {label:'Batalkan pesanan',command:'/batal'},...(support?.orderOptions(order) || []),{label:'Hubungi admin',command:'/chat'}]};
    };
    const paymentNavigation=o=>this.menus.create(message.jid,paymentMenu(o));
    const cancellingStatus = async () => {
      const order=c.order;
      const oldQr=message.boundOrderId===order.id && message.menuCard?.kind==='photo' ? message.menuCard : undefined;
      await this.transport.retirePaymentCards(message.jid,order,oldQr);
      return this.menus.create(message.jid,{buyer:c.buyer,route:'command',banner:false,orderId:order.id,version:order.version,
        edit:oldQr?undefined:message.menuCard,question:renderMessage('MAZY STORE · PEMBAYARAN',[
          'ID Pesanan: '+order.id+'\nStatus: Pembatalan sedang diproses',
          'Jangan bayar QRIS lama. Bot akan cek ulang ke AutoGoPay. Kalau dana sudah terpotong, hubungi admin.',
        ]),
        options:[{label:'Cek pembatalan',buttonText:'Cek pembatalan',command:'/batal'},{label:'Hubungi admin',buttonText:'Hubungi admin',command:'/chat'}]});
    };
    const expiredStatus = async () => {
      const order=c.order;
      const oldQr=message.boundOrderId===order.id && message.menuCard?.kind==='photo' ? message.menuCard : undefined;
      await this.transport.retirePaymentCards(message.jid,order,oldQr);
      return this.menus.create(message.jid,{buyer:c.buyer,route:'command',banner:false,orderId:order.id,edit:oldQr?undefined:message.menuCard,
        question:renderMessage('MAZY STORE · PEMBAYARAN',['ID Pesanan: '+order.id+'\nStatus: Batas waktu bayar habis',
          'QRIS lama sudah tidak berlaku. Bot akan menutup pesanan ini otomatis. Jika dana sudah terpotong, hubungi admin.']),
        options:[...(order.payment_method==='autogopay' ? [{label:'Cek Status Pembayaran',buttonText:'Cek Status Pembayaran',command:'/sudahbayar'}] : []),{label:'Katalog utama',command:'/menu'},{label:'Hubungi admin',command:'/chat'}]});
    };
    const refreshExpiredPayment = async () => {
      const oldOrder=c.order;
      try { c.order=await this.transport.paymentExpiry.expire(oldOrder); }
      catch(error) { if(error.status!==409)throw error; c.order=await api.order(oldOrder.id); }
    };
    const showPayment = async order => {
      const result=await this.transport.payment(c.buyer,order,`${event}:payment`,paymentMenu(order));
      if(result==='expired'){
        c.order=order;
        return expiredStatus();
      }
      if(result==='cancelling'){
        c.order=await api.order(order.id);
        return c.order.status==='awaiting_payment' ? cancellingStatus() : active();
      }
      return result;
    };
    const active = async () => {
      if (!c.order) {
        const {items}=await api.giveawayHistory(c.buyer);
        if (items.length) return this.giveaway.history(message,items);
        return info('Tidak ada pesanan aktif. Ketik /menu untuk belanja atau /chat untuk menghubungi admin.');
      }
      if (c.order.giveaway_id) return this.giveaway.orderCard(message,c.order);
      if(expiredPayment(c.order))return expiredStatus();
      if(needsProof(c.order))return requestProof();
      if(c.order.status==='awaiting_payment' && c.order.payment_method==='autogopay' && c.order.cancel_requested)return cancellingStatus();
      if(c.order.status==='awaiting_payment')return showPayment(c.order);
      const content = c.order.status === 'processing' && isManualOrder(c.order)
        ? claimMessage(c.order, Boolean(support))
        : renderMessage('MAZY STORE · PESANAN', [orderText(c.order), c.order.status === 'review' ? 'Bukti sedang diperiksa admin.' : c.order.status === 'refund_pending' ? c.order.refund_accepted ? 'Refund sudah kamu setujui. Tunggu admin mengembalikan uang.' : 'Admin menawarkan refund. Pilih Setujui refund sebelum admin mengembalikan uang.' : c.order.supplier_state==='attention' || c.order.supplier_state==='uncertain' ? 'Pesanan sedang diproses. /chat untuk menghubungi admin.' : 'Barang dikirim otomatis oleh bot. Status menjadi Selesai setelah seluruh barang berhasil dikirim.']);
      return commands(content,[...(support?.orderOptions(c.order) || []),...(['awaiting_proof','review'].includes(c.order.status)?[{label:'Batalkan pesanan',command:'/batal'}]:[]),...(c.order.status==='refund_pending'&&!c.order.refund_accepted?[{label:'Setujui refund',buttonText:'Setujui refund',command:'/setujui'}]:[]),{label:'Hubungi admin',command:'/chat'},{label:'Katalog utama',command:'/menu'}],c.order.id);
    };
    const options = async (title, sections, state, entries, image) => {
      await save({ ...state, options: entries });
      return this.menus.create(message.jid,{buyer:c.buyer,route:'buyer',footer:state.stage === 'menu' ? this.socialLinks.footer() : '',stage:state.stage,view:{stage:state.stage,groupId:state.groupId,categoryId:state.categoryId,variantId:state.variantId},options:entries,question:renderMessage(title,sections),edit:message.menuCard,page:message.navigationPage},image);
    };
    const menu = async (groupId=null) => {
      const {categories,variants,groups=[]}=await api.catalog();
      const group=groups.find(item=>item.id===groupId);
      if(groupId!==null && !group)return menu();
      const items=catalogEntries(categories,groups,groupId);
      const categoryIds=new Set(items.filter(item=>item.type==='category').map(item=>item.id));
      const previews=await supplierPrices(api,variants.filter(v=>categoryIds.has(v.category_id)));
      const entries=items.map(cat=>{
        if(cat.type==='catalogGroup')return {type:cat.type,id:cat.id,label:cat.name};
        const rows = variants.filter(v => v.category_id === cat.id && !v.archived);
        const inStock=rows.some(v=>listedStock(v,previews)>0);
        return { type: 'category', id: cat.id, button: 'Katalog', inStock, label: cat.name };
      });
      if(group)entries.push({type:'home',label:'Kembali ke katalog utama'});
      return options(group?.name || 'MAZY STORE | KATALOG',
        [...(!group?['Selamat datang di Mazy Store!','Total pembelian kamu: '+money(c.purchases?.total ?? 0)+'\nPesanan selesai: '+(c.purchases?.count ?? 0)]:[]),
          items.length?'Pilih menu dibawah ini:':'Belum ada produk.'],
        {stage:group?'catalogGroup':'menu',groupId},entries);
    };
    const variants = async (categoryId, groupId=null) => {
      const catalog = await api.catalog();
      const cat = catalog.categories.find(row => row.id === categoryId);
      if (!cat) return menu();
      const rows = catalog.variants.filter(v => v.category_id === categoryId && !v.archived);
      const previews=await supplierPrices(api,rows);
      const entries = rows.map(v => {
        const stock=listedStock(v,previews);
        return {type:'variant',id:v.id,inStock:stock>0,catalogRows:[catalogTableRow(v,previews)],label:markUnavailable(stock,`${v.name}\n${catalogPriceText(listedPrice(v,previews))}${v.delivery_mode==='auto'?' · Stok: '+stock:stock>0?' · Ready':''}`)};
      });
      const originGroup=groupId!=null && cat.group_id===groupId && catalog.groups?.some(group=>group.id===groupId) ? groupId : null;
      if(originGroup!=null)entries.push({type:'home',id:originGroup,label:'Kembali'});
      entries.push({type:'home',label:'Katalog utama'},{type:'help',label:'Hubungi admin'});
      const picture=this.local.authGet('catalog-image:'+categoryId);
      return options(cat.name, [rows.length ? '' : 'Belum ada varian.'], { stage: 'variant', categoryId, groupId:originGroup }, entries,
        picture ? Buffer.from(picture,'base64') : undefined);
    };
    const quantityLimit = async v => Math.min(this.config.maxQuantity,available(v),
      v.supplier_id ? await api.suppliers.quantityLimit(v.supplier_id) : 100);
    const quantity = async (state, notice = '', custom = false) => {
      if(expiredPayment(c.order))this.local.authSet('payment-expiry-checkout:'+c.buyer,c.order.id);
      const catalog = await api.catalog(), v = catalog.variants.find(row => row.id === state.variantId && !row.archived);
      if (!v || available(v)<1) { await menu(); return info('Varian sedang Kosong. Pilih produk lain.'); }
      const limit = await quantityLimit(v);
      if (!limit) { await menu(); return info('Varian sedang Kosong. Pilih produk lain.'); }
      const amount = Math.max(1,Math.min(limit,Number.isSafeInteger(state.quantity)?state.quantity:1));
      let price={unit:v.price,total:v.price*amount,fee:0};
      if (hasSupplierMarkup(v)) {
        try { price=await api.suppliers.preview(v,amount); }
        catch(error) { return info(error.message); }
        if (price.total<1) return info('Harga varian supplier belum tersedia.');
      }
      const cart = {stage:custom?'quantity_custom':'quantity',variantId:v.id,categoryId:v.category_id,groupId:state.groupId ?? null,quantity:amount,price:v.price,expectedTotal:price.total,terms:v.terms,deliveryMode:v.delivery_mode || 'manual'};
      await save(cart);
      const entries = custom ? [
        {type:'quantitySet',quantity:amount,label:'Kembali ke jumlah',row:0},
        {type:'home',label:'Katalog utama',row:0},
      ] : [
        {type:'quantitySet',quantity:Math.max(1,amount-1),label:'-',row:0},
        {type:'quantitySet',quantity:amount,label:String(amount),row:0},
        {type:'quantitySet',quantity:Math.min(limit,amount+1),label:'+',row:0},
        {type:'quantityCustom',label:'Masukkan kuantitas custom',row:1},
        {type:'quantityCheckout',label:'Lanjut bayar',row:2},
        {type:'quantityBack',label:'Kembali ke varian',row:3},
        {type:'home',label:'Katalog utama',row:3},
      ];
      return this.menus.create(message.jid,{buyer:c.buyer,route:'buyer',layout:'quantity',view:cart,options:entries,edit:message.menuCard,question:renderMessage('MAZY STORE | JUMLAH',[
        notice,
        'Produk: '+(catalog.categories.find(cat=>cat.id===v.category_id)?.name || '')+'\nVarian: '+v.name+'\nHarga satuan: '+money(price.unit)+orderFeeText(price.fee)+'\nJumlah: *'+amount+'*\nTotal: *'+money(price.total)+'*\n'+(hasSupplierMarkup(v) ? 'Stok: '+price.stock : availability(v)),
        '*Deskripsi*\n'+v.terms,
        custom?'Ketik kuantitas 1–'+limit+' di chat.':'Atur jumlah dengan tombol - / +, lalu pilih Lanjut bayar. Untuk mengetik jumlah, pilih Masukkan kuantitas custom.',
      ])});
    };
    const checkout = async state => {
      if(message.repeated)return quantity(state,'Tombol pembayaran ini sudah digunakan. Periksa jumlah sebelum melanjutkan.');
      if(expiredPayment(c.order)){
        this.local.authSet('payment-expiry-checkout:'+c.buyer,c.order.id);
        await refreshExpiredPayment();
        if(c.order.status==='cancelled'){
          await this.transport.retirePaymentCards(message.jid,c.order);
          c.order=null;
        }
      }
      if(c.order)return active();
      const v = (await api.catalog()).variants.find(row=>row.id===state.variantId && !row.archived);
      if(!v || available(v)<1)return quantity(state);
      const limit=await quantityLimit(v);
      if(!Number.isSafeInteger(state.quantity) || state.quantity<1 || state.quantity>limit)return quantity(state,'Stok atau batas jumlah berubah. Periksa kembali jumlah pesanan.');
      if(v.price!==state.price || v.terms!==state.terms || (v.delivery_mode || 'manual')!==state.deliveryMode)return quantity(state,'Harga atau deskripsi berubah. Periksa rincian terbaru sebelum melanjutkan.');
      let order;
      try {
        order=await api.createOrder({key:event,buyer:c.buyer,variantId:v.id,quantity:state.quantity,expectedPrice:state.price,expectedTotal:state.expectedTotal,expectedTerms:state.terms,expectedDeliveryMode:state.deliveryMode,qrisVersion:createHash('sha256').update(this.config.qris).digest('hex')},v);
      } catch(error) {
        if (['SUPPLIER_UNAVAILABLE','SUPPLIER_QUANTITY','SUPPLIER_PRICE_CHANGED'].includes(error.code)) return quantity(state,error.message);
        throw error;
      }
      await showPayment(order);
      await save({stage:'ordered'});
    };
    const submitProof = async () => {
      try {
        const buffer=await message.image();
        if(c.order.status==='awaiting_proof')c.order=await action('submit_proof');
        const caption=renderMessage('BUKTI PEMBAYARAN',[`ID: ${c.order.id}\nBuyer: ${c.buyer.slice(3)}\nProduk: ${c.order.product}\nVarian: ${c.order.variant}\nJumlah: ${c.order.quantity}\nTotal: ${money(c.order.total)}`]);
        const sent=await this.transport.image(this.config.adminId,buffer,caption,context);
        c.order=await action('proof_sent');
        this.menus.updateOrder(sent,c.order);
        return this.transport.proofResult(message.jid,c.order.id,'Bukti diterima. Menunggu verifikasi admin.');
      } catch(error) {
        c.order=await api.order(c.order.id);
        if(!needsProof(c.order))return active();
        return requestProof(error.message?.startsWith('Gambar terlalu besar') ? error.message : 'Bukti belum berhasil dikonfirmasi. Coba kirim ulang fotonya.');
      }
    };
    if (message.boundOrderId && ['/done','/batal','/setujui','/sudahbayar'].includes(command)) {
      if (c.order?.id !== message.boundOrderId) return needsProof(c.order) ? requestProof() : info('Kartu ini milik pesanan ' + message.boundOrderId + '. Pesanan sudah berubah; gunakan /pesanan untuk melihat status terbaru.');
      if (message.boundVersion !== undefined && c.order.version !== message.boundVersion) return active();
    }
    const proofReply=message.quotedId && this.local.authGet('proof-request:'+message.jid+':'+message.quotedId);
    if(message.image && proofReply && proofReply.orderId!==c.order?.id)return needsProof(c.order)?requestProof('Pesan yang dibalas milik pesanan lama. Kirim foto untuk pesanan saat ini.'):info('Pesan yang dibalas milik pesanan lama. Buka Pesanan saya untuk melihat status terbaru.');
    const catalogStart=text.match(/^\/start\s+katalog(?:_([1-9]\d*))?$/);
    if(catalogStart){
      const categoryId=Number(catalogStart[1]);
      await this.transport.keyboard(message.jid);
      return Number.isSafeInteger(categoryId) ? variants(categoryId) : menu();
    }
    if(support){
      const orderId=message.boundOrderId || c.order?.id;
      if(['/tiket','/chat'].includes(command))return help();
      if(command==='/klaim')return support.claim(c.buyer,orderId,c.session.profile);
      if(command==='/lapor')return orderId ? support.startReport(c.buyer,orderId,c.session.profile,event) : support.chooseOrder(c.buyer);
    }
    if(command==='/klaim')return info('Klaim lewat bot belum tersedia. Cek kembali lewat Pesanan saya.');
    if(command==='/start')await this.transport.keyboard(message.jid);
    if(message.refreshMenu)return message.menuView?.stage==='variant'?variants(message.menuView.categoryId,message.menuView.groupId ?? null):menu(message.menuView?.groupId ?? null);
    const option = message.menuOption;
    if(command==='/menu' || command==='/start')return menu();
    if(option?.type==='home')return menu(option.id ?? null);
    if(option?.type==='catalogGroup')return menu(option.id);
    if(option?.type==='category')return variants(option.id,message.menuView?.groupId ?? null);
    if(option?.type==='variant')return quantity({variantId:option.id,groupId:message.menuView?.groupId ?? null});
    if(option?.type==='quantitySet')return quantity({...message.menuView,quantity:option.quantity});
    if(option?.type==='quantityCustom')return quantity(message.menuView,'',true);
    if(option?.type==='quantityBack')return variants(message.menuView.categoryId,message.menuView.groupId ?? null);
    if(option?.type==='quantityCheckout')return checkout(message.menuView);
    const state = c.session;
    if(!option && !command.startsWith('/') && !message.image && !message.hasDocument && state.buyerUiVersion===5 && ['quantity','quantity_custom'].includes(state.stage)) {
      if(state.stage==='quantity')return quantity(state,'Pilih Masukkan kuantitas custom untuk mengetik jumlah di chat.');
      const v=(await api.catalog()).variants.find(row=>row.id===state.variantId && !row.archived);
      if(!v || available(v)<1)return quantity(state);
      const limit=await quantityLimit(v);
      if(!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text)<1 || Number(text)>limit)return quantity(state,'Masukkan angka bulat 1–'+limit+'.',true);
      return quantity({...state,quantity:Number(text)});
    }
    if(needsProof(c.order)) {
      if(expiredPayment(c.order) && (command==='/pesanan' || command==='/done' || message.image))return expiredStatus();
      if(message.image)return submitProof();
      if(command!=='/batal')return requestProof(message.hasDocument ? 'Kirim sebagai Foto, bukan File.' : '');
    }
    if (command === '/pesanan') return active();
    if (command === '/chat' || command === '/tiket') return help();
    if (command === '/batal') {
      if (!c.order) return info('Tidak ada pesanan aktif.');
      if (c.order.giveaway_id) return info('Hubungi admin jika kamu perlu membatalkan Giveaway.');
      if (['awaiting_payment','awaiting_proof','review'].includes(c.order.status)) {
        const automatic = c.order.payment_method==='autogopay';
        const updated = automatic ? await this.transport.autoPayment.cancel(c.order,{action:'cancel',actor:c.buyer,key:event+':cancel',expectedVersion:c.order.version}) : await action('cancel');
        c.order = updated;
        if(updated.status!=='cancelled')return updated.status==='awaiting_payment' && updated.cancel_requested ? cancellingStatus() : active();
        await save({ stage: 'menu' });
        const cancelled = 'Pesanan dibatalkan. Jika sudah terlanjur membayar, ketik /chat dan kirim bukti langsung ke admin.';
        return automatic ? info(cancelled) : this.transport.proofResult(message.jid,updated.id,cancelled);
      }
      return info('Pembayaran sudah disetujui sehingga pesanan tidak bisa dibatalkan. Refund harus ditawarkan admin dan disetujui buyer.\n/pesanan - Lihat status refund\n/chat - Hubungi admin');
    }
    if (command === '/setujui') {
      if (!c.order || c.order.status !== 'refund_pending') return info('Belum ada penawaran refund untuk disetujui. Ketik /pesanan untuk melihat status.');
      if (c.order.refund_accepted) return info('Refund sudah kamu setujui. Tunggu admin mengembalikan uang.\n/chat - Hubungi admin');
      const updated = await action('accept_refund', { expectedVersion: c.order.version });
      await notice(renderMessage('ADMIN · REFUND', [orderText(updated), 'Buyer sudah menyetujui refund. Kembalikan uang melalui chat pribadi buyer, lalu reply pesan ini:\n/selesai - Tandai uang sudah dikembalikan']));
      return info('Refund sudah kamu setujui. Uang belum dikembalikan; tunggu admin memproses pengembalian uang.\n/chat - Hubungi admin');
    }
    if (command === '/sudahbayar' || (command==='/done' && c.order?.payment_method==='autogopay')) {
      if(!c.order || c.order.payment_method!=='autogopay')return info('Tidak ada pesanan AutoGoPay aktif.');
      if(c.order.status!=='awaiting_payment')return active();
      const expired=expiredPayment(c.order);
      const result=expired ? await refreshExpiredPayment() : await this.transport.autoPayment.check(c.order);
      if(!expired)c.order=await api.order(c.order.id);
      if(c.order.status!=='awaiting_payment'){
        if(c.order.status==='cancelled'){
          await this.transport.retirePaymentCards(message.jid,c.order);
          return info('Pesanan lama sudah dibatalkan. Kamu bisa membuat pesanan baru dari katalog. Jika uang sudah terpotong, hubungi admin sebelum membayar ulang.');
        }
        if(c.order.status==='completed')return info('Pembayaran terverifikasi. Pesanan selesai.');
        return active();
      }
      if(expiredPayment(c.order))return expiredStatus();
      if(c.order.cancel_requested)return cancellingStatus();
      const notice=result==='pending'?'Pembayaran belum terdeteksi. Jika sudah membayar, coba kembali beberapa saat lagi. Jangan bayar ulang.':result==='cooldown'?'Tunggu minimal 5 detik sebelum mengecek kembali.':'Pembayaran belum dapat diverifikasi. Coba lagi atau hubungi admin. Jangan bayar ulang.';
      return this.menus.create(message.jid,{...paymentMenu(c.order),question:renderMessage('MAZY STORE · PEMBAYARAN',[orderText(c.order),paymentDeadlineText(c.order),notice]),edit:message.menuCard});
    }
    if (command === '/done') {
      if (!c.order) return info('Belum ada order aktif. Ketik /menu.');
      if(expiredPayment(c.order))return expiredStatus();
      if(c.order.status==='awaiting_payment' && !message.buttonAction)return paymentNavigation(c.order);
      if (c.order.status === 'awaiting_payment') {
        c.order = await action('done');
      }
      else if (c.order.status !== 'awaiting_proof') return active();
      return requestProof();
    }
    if (message.image) {
      if (c.order?.status === 'awaiting_payment') return info('Pilih Kirim Bukti Pembayaran terlebih dahulu, kemudian kirim ulang fotonya.');
      if (c.order?.status === 'review') return info('Bukti sudah diteruskan dan menunggu verifikasi.\n/batal - Batalkan pesanan langsung\n/chat - Hubungi admin');
      return help();
    }
    if (command === '/kembali' && !message.buttonAction)return info('Gunakan pilihan Kembali pada menu.');
    if (command === '/kembali') {
      if (c.order) return menu();
      const previous = message.menuView || c.session;
      if (previous.stage === 'quantity') return variants(previous.categoryId,previous.groupId ?? null);
      return menu();
    }
    if (command.startsWith('/')) return info('Perintah tersedia:\n/menu: katalog\n/pesanan: status order\n/done: kirim bukti pembayaran\n/batal: batalkan sebelum pembayaran disetujui\n/setujui: setujui penawaran refund\n/chat: link Telegram admin');
    if (c.session.buyerUiVersion !== 5) return menu();
    if (option?.type === 'help') return help();
    if (option?.type === 'order') return active();
    if (c.order) return active();
    if (option?.type === 'quantity') return quantity(state);
    return info('Pilihan tidak valid. Pilih melalui tombol Menu.\n/menu: buka katalog\n/kembali: langkah sebelumnya');
  }
}
