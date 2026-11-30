import { InteractiveMenu } from './menu.js';
import { orderStatus } from './admin/render.js';
import { orderActions } from './admin/actions.js';
import { generateDynamicQris, renderQris } from './qris.js';
import { generateMessageIDV2 } from 'baileys';
import { renderMessage, splitMessage } from './ui.js';
import { sendNewsletterImage } from './newsletter-image.js';

export class Transport {
  constructor(store, api, config) { this.menus=new InteractiveMenu(store,this);this.store = store; this.api = api; this.config = config; this.socket = null; this.draining = false; this.mapping = false; this.nextBroadcastAt = 0; }
  attach(socket) { this.socket = socket; }
  detach(socket) { if (this.socket === socket) this.socket = null; }
  async send(jid, content, fixedMessageId = null) {
    const socket = this.socket;
    if (!socket) throw new Error('WhatsApp belum tersambung.');
    const messageId = fixedMessageId || generateMessageIDV2(socket.user?.id);
    this.store.markOutgoing(messageId);
    if (jid.endsWith('@newsletter') && Buffer.isBuffer(content.image)) return sendNewsletterImage(socket, jid, content, messageId);
    return socket.sendMessage(jid, content, { messageId });
  }
  async text(jid, text, id, context = null) {
    if(context?.orderId && (jid===this.config.adminJid && context.kind!=='menu' || context.role==='admin')) {
      this.store.enqueue(id,jid,{kind:'order_notice',text,context});return;
    }
    splitMessage(text).forEach((part, index) => this.store.enqueue(`${id}:part${index}`, jid, { kind: 'text', text: part, context }));
  }
  async orderNavigation(jid,text,orderId) {
    const order=await this.api.order(orderId);
    if(jid!==this.config.adminJid && ['cancelled','completed','refunded'].includes(order.status))return this.send(jid,{text});
    if(jid!==this.config.adminJid) {
      const options = [
        ...(order.status === 'refund_pending' && !order.refund_accepted ? [{label:'Setujui refund',command:'/setujui'}] : []),
        ...(['awaiting_payment','awaiting_proof','review'].includes(order.status) ? [{label:'Batalkan pesanan',command:'/batal'}] : []),
        {label:'Pesanan saya',command:'/pesanan'}, {label:'Hubungi admin',command:'/chat'}, {label:'Katalog utama',command:'/menu'},
      ];
      return this.menus.create(jid,{buyer:order.buyer,route:'command',orderId:order.id,version:order.version,question:text.replace(/\/setujui[^\n]*/g,'Pilih Setujui refund pada menu.'),options});
    }
    text=text.replace(/^Status:.*$/gm,'Status: '+orderStatus(order));
    const question=text.split('\n').filter(line=>!/^\s*(Reply|\/(setujui|tolakbukti|batal|selesaikan|selesai|refund|lanjutkan))/.test(line)).join('\n');
    return this.menus.create(jid,{buyer:this.config.adminJid,route:'order',orderId,status:order.status,version:order.version,question,options:orderActions(order)});
  }
  async payment(jid, order, id, menu = null) {
    const { createHash } = await import('node:crypto');
    const version = createHash('sha256').update(this.config.qris).digest('hex');
    if (order.qris_version !== version) throw new Error('QRIS order berbeda dari konfigurasi sekarang. Hubungi admin.');
    this.store.transaction(()=>{
    this.store.enqueue(id, jid, { kind: 'qris', total: order.total, caption: renderMessage('MAZY STORE · PEMBAYARAN', [`ID: ${order.id}\nMerchant: ${this.config.merchant}\nTotal: Rp${order.total.toLocaleString('id-ID')}`, 'Setelah membayar, pilih Sudah Bayar pada menu lalu kirim foto bukti pembayaran.', '/batal: batalkan pesanan']), context: null });
      if(menu)this.store.enqueue(`${id}:menu`,jid,{kind:'menu',menu,dependsOn:id});
    });
  }
  async image(jid, buffer, caption, context = null) {
    if (!this.socket) throw new Error('WhatsApp belum tersambung.');
    const order = context?.orderId && jid === this.config.adminJid ? await this.api.order(context.orderId) : null;
    const result = order
      ? await this.menus.create(jid,{buyer:this.config.adminJid,route:'order',orderId:order.id,status:order.status,version:order.version,question:caption,options:orderActions(order)},buffer)
      : await this.send(jid, {image:buffer,caption});
    if (!result?.key?.id) throw new Error('Pengiriman gambar belum terkonfirmasi.');
    if (context) this.store.enqueue('ref:' + result.key.id, jid, {context}, 'mapping', result.key.id);
    return result;
  }
  async drain() {
    if (this.draining || !this.socket) return;
    this.draining = true;
    try {
      let job;
      while (this.socket && (job = this.store.next() || (Date.now() >= this.nextBroadcastAt ? this.store.next('broadcast') : null))) {
        if (job.status === 'broadcast') this.nextBroadcastAt = Date.now() + 5000;
        if(['poll','menu'].includes(job.payload.kind) && job.payload.dependsOn && this.store.outboxStatus(job.payload.dependsOn)!=='sent'){this.store.setStatus(job.id,'retired');continue;}
        let content;
        try {
          if (job.payload.kind === 'broadcast_image') {
            const image = this.store.authGet(job.payload.mediaKey);
            if (!image) throw new Error('Gambar broadcast tidak tersedia.');
            content = {image:Buffer.from(image,'base64'),caption:job.payload.text};
          } else content = job.payload.kind === 'qris'
            ? { image: await renderQris(generateDynamicQris(this.config.qris, job.payload.total, this.config.merchant)), caption: job.payload.caption }
            : { text: job.payload.text };
        } catch { this.store.setStatus(job.id, 'uncertain'); continue; }
        this.store.setStatus(job.id, 'sending');
        try {
          if (job.payload.kind === 'delivery') {
            try { await this.api.delivery(job.payload.orderId,{mode:'start',part:job.payload.part}); }
            catch(error) {
              this.store.setStatus(job.id,error.status===409?'retired':'uncertain');
              continue;
            }
          }
          const sent = job.payload.kind==='order_notice' ? await this.orderNavigation(job.jid,job.payload.text,job.payload.context.orderId) : ['poll','menu'].includes(job.payload.kind) ? await this.menus.create(job.jid,job.payload.menu) : await this.send(job.jid, content, job.payload.waId);
          if (!sent?.key?.id) throw new Error('No WA message id');
          if(job.payload.kind==='delivery' && sent.key.id!==job.payload.waId)throw new Error('Unexpected delivery message id');
          this.store.saveMessage(sent.key.id, sent.message);
          this.store.setStatus(job.id, job.payload.context ? 'mapping' : 'sent', sent.key.id);
          if(job.payload.kind==='delivery')await this.api.delivery(job.payload.orderId,{mode:'sent',waId:job.payload.waId});
        } catch {
          this.store.setStatus(job.id, 'uncertain');
          if(job.payload.kind==='delivery') {
            try {await this.api.delivery(job.payload.orderId,{mode:'uncertain',waId:job.payload.waId});}catch { /* D1 retains sending until the next inspection. */ }
          }
          break;
        }
      }
    } finally { this.draining = false; }
    await this.drainMappings();
  }

  async drainMappings() {
    if (this.mapping) return;
    this.mapping = true;
    try {
      let job;
      while ((job = this.store.next('mapping'))) {
        try {
          if (job.payload.context) await this.api.map({ ...job.payload.context, jid: job.jid, waId: job.wa_id });
          this.store.setStatus(job.id, 'sent');
        } catch { break; }
      }
    } finally { this.mapping = false; }
  }
}
