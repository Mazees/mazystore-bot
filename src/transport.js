import { preserveRichLineBreaks } from './ai-rich.js';
import { deliveryMessage } from './delivery-message.js';
import { readFile } from 'node:fs/promises';
import { needsProof, proofKeyboard, proofCaption } from './proof.js';
import { createHash } from 'node:crypto';
import { InteractiveMenu } from './menu.js';
import { money, orderStatus } from './admin/render.js';
import { orderMenuActions } from './admin/actions.js';
import { generateDynamicQris, renderQris } from './qris.js';
import { telegramId, telegramActionLink, mainKeyboard } from './telegram.js';
import { renderMessage, splitMessage } from './ui.js';
import { telegramMarkdown, telegramPlain } from './ai-markdown.js';
import { paymentDeadline, paymentDeadlineText } from './payment-deadline.js';
import { chatSessionKeyboard, isPrivateTicketForum } from './tickets.js';
import { claimMessage, isClaimMessage } from './contact.js';

export class Transport {
  constructor(store, api, config) { this.menus=new InteractiveMenu(store,this);this.store = store; this.api = api; this.config = config; this.client = null; this.draining = false; this.mapping = false; this.nextBroadcastAt = 0; this.blockedUntil=0; }
  attach(client) {this.client=client;}
  async send(jid, content) {
    if(!this.client)throw new Error('Telegram belum tersambung.');
    const chat_id=jid.startsWith('tg:')?telegramId(jid):jid;
    if(!jid.startsWith('tg:') && !/^-[1-9]\d*$/.test(jid) && !/^@[A-Za-z0-9_]+$/.test(jid))throw new Error('Tujuan bukan chat Telegram.');
    if(content.markup?.keyboard && this.support?.chatSession(jid))content={...content,markup:chatSessionKeyboard};
    if(content.document){
      const captions=content.captionChunks || [''];
      const sent=await this.client.call('sendDocument',{chat_id,document:content.document,document_filename:content.filename,
        caption:captions[0],parse_mode:'HTML',reply_markup:content.markup,disable_content_type_detection:true});
      // Telegram document captions are limited to 1024 characters. Preserve overflow as replies.
      for(const caption of captions.slice(1))await this.client.call('sendMessage',{chat_id,text:caption,parse_mode:'HTML',
        reply_parameters:{message_id:sent.message_id}});
      return {id:String(sent.message_id),kind:'document',fileId:sent.document?.file_id,message:sent};
    }
    if(content.richHtml || content.richMarkdown!==undefined){
      let mediaHash,mediaId;
      if(content.separateCatalogImage && content.image){
        mediaHash=createHash('sha256').update(content.image).digest('hex');
        mediaId=content.edit?.mediaId;
        if(content.edit?.mediaHash!==mediaHash || !mediaId){
          const mediaMessage=await this.client.call('sendDocument',{
            chat_id,document:content.image,document_filename:'katalog.png',document_mime_type:'image/png',
            disable_content_type_detection:true,
          });
          mediaId=String(mediaMessage.message_id);
        }
      }
      const image=content.separateCatalogImage ? undefined : content.image;
      const media=image?[{id:'banner',media:{type:'photo',media:Buffer.isBuffer(image)?'attach://banner':image}}]:undefined;
      const rich_message={...(content.richMarkdown!==undefined?{markdown:(image?'<img src="tg://photo?id=banner"/>\n\n':'')+preserveRichLineBreaks(content.richMarkdown)}:{html:(image?'<img src="tg://photo?id=banner"/>':'')+content.richHtml}),...(media?{media}:{})};
      const payload={chat_id,rich_message,reply_markup:content.markup};
      const edit=content.edit;
      let sent;
      if(edit?.kind==='rich'){
        try {
          sent=await this.client.call('editMessageText',{...payload,message_id:Number(edit.id),banner:Buffer.isBuffer(image)?image:undefined});
        } catch(error){
          if(error.notModified)return {id:String(edit.id),kind:'rich',mediaHash,mediaId};
          if(!error.editUnavailable)throw error;
        }
      }
      if(!sent)sent=await this.client.call('sendRichMessage',{...payload,banner:Buffer.isBuffer(image)?image:undefined});
      if(edit && String(edit.id)!==String(sent.message_id)){
        await this.client.call('editMessageReplyMarkup',{chat_id,message_id:Number(edit.id),reply_markup:{inline_keyboard:[]}}).catch(()=>{});
      }
      return {id:String(sent.message_id),kind:'rich',message:sent,mediaHash,mediaId};
    }
    let text=content.text || content.caption || '';
    const link=!content.standardMarkdown && !content.html && !content.plain && !content.markup && telegramActionLink(text);
    if(link){content={...content,markup:{inline_keyboard:[[{text:/CLAIM/.test(text)?'CLAIM':'Buka chat',url:link,style:'primary'}]]}};text=text.replace(link,'').trim();}
    const chunks=content.htmlChunks || (content.plain ? splitMessage(text,4000) : content.html ? [text] : telegramMarkdown(text,{template:!content.standardMarkdown,empty:text}));
    const caption=chunks[0];
    const captionFits=chunks.length===1 && (content.plain ? caption : telegramPlain(caption)).length<=1024;
    const parse_mode=content.plain?undefined:'HTML';
    const assetVersion=Buffer.isBuffer(content.image)?':'+createHash('sha256').update(content.image).digest('hex'):'';
    const cache=content.assetKey?'telegram:file:'+this.client.me.id+':'+content.assetKey+assetVersion:null;
    let photo=cache&&this.store.authGet(cache) || content.image;
    const base={chat_id,parse_mode,reply_markup:content.markup || undefined};
    const target={...base,message_thread_id:content.threadId,protect_content:content.protectContent};
    const sendFormatted=async (method, payload, field)=>{
      try { return await this.client.call(method,payload); }
      catch(error) {
        if(content.plain || !error.entityParseError || payload[field]===undefined)throw error;
        return this.client.call(method,{...payload,parse_mode:undefined,[field]:telegramPlain(payload[field])});
      }
    };
    let sent,kind=photo?'photo':'text';
    const switchCatalogPhoto=photo && content.edit && [content.edit.assetKey,content.assetKey].some(key=>key?.startsWith('catalog-image:'));
    if(switchCatalogPhoto){
      const upload=Buffer.isBuffer(photo);
      try {
        const result=await this.client.call('editMessageMedia',{chat_id,message_id:Number(content.edit.id),
          media:{type:'photo',media:upload?'attach://catalog_photo':photo,parse_mode,caption:captionFits?caption:'Rincian katalog ada pada pesan berikut.'},
          reply_markup:captionFits?base.reply_markup:{inline_keyboard:[]},catalog_photo:upload?photo:undefined});
        const fileId=result.photo?.at(-1)?.file_id;
        if(cache&&fileId)this.store.authSet(cache,fileId);
        if(captionFits)sent=result;
        else photo=null;
      } catch(error){
        if(error.notModified && captionFits)return {id:String(content.edit.id),kind:'photo',fileId:content.edit.fileId};
        if(error.notModified)photo=null;
        else if(!error.editUnavailable)throw error;
      }
    }
    if(!switchCatalogPhoto && content.edit?.kind==='photo' && !captionFits) {
      try {await this.client.call('editMessageCaption',{chat_id,message_id:Number(content.edit.id),caption:'Rincian tersedia pada pesan berikut.',reply_markup:{inline_keyboard:[]}});photo=null;}
      catch(error){if(error.notModified)photo=null;else if(!error.editUnavailable)throw error;}
    }

    if(!switchCatalogPhoto && content.edit?.kind==='photo' && captionFits) {
      try {sent=await sendFormatted('editMessageCaption',{...base,message_id:Number(content.edit.id),caption},'caption');kind='photo';}
      catch(error){if(error.notModified)return{id:String(content.edit.id),kind:'photo',fileId:content.edit.fileId};if(!error.editUnavailable)throw error;}
    } else if(!switchCatalogPhoto && content.edit?.kind==='text' && chunks.length===1) {
      try {sent=await sendFormatted('editMessageText',{...base,message_id:Number(content.edit.id),text:caption},'text');kind='text';}
      catch(error){if(error.notModified)return{id:String(content.edit.id),kind:'text'};if(!error.editUnavailable)throw error;}
    }
    if(!sent){
      if(photo){
        const result=await sendFormatted('sendPhoto',{...target,photo,caption:captionFits?caption:undefined,reply_markup:captionFits?base.reply_markup:undefined},'caption');
        const fileId=result.photo?.at(-1)?.file_id;
        if(cache&&fileId)this.store.authSet(cache,fileId);
        sent=result;
      }
      if(!photo || !captionFits){
        for(let i=0;i<chunks.length;i++)sent=await sendFormatted('sendMessage',{...target,text:chunks[i],entities:i===0?content.entities:undefined,reply_markup:i===chunks.length-1?base.reply_markup:undefined},'text');
        kind='text';
      }
    }
    return{id:String(sent.message_id),kind,fileId:sent.photo?.at(-1)?.file_id || (kind==='photo'?content.edit?.fileId:undefined),message:sent};
  }
  async keyboard(jid) {return this.client.call('sendMessage',{chat_id:telegramId(jid),text:'MAZY STORE\nPilih menu di bawah.',reply_markup:mainKeyboard});}
  async requestProof(jid, order, {notice='',reason,sourceCard} = {}) {
    if(jid!==order.buyer || !needsProof(order))throw new Error('Order tidak sedang menunggu bukti.');
    if(sourceCard) {
      try {await this.client.call('editMessageReplyMarkup',{chat_id:telegramId(jid),message_id:Number(sourceCard.id),reply_markup:{inline_keyboard:[]}});}
      catch { /* Old menu actions remain guarded by the current order status. */ }
    }
    const reasonKey='proof-reason:'+order.id;
    if(reason!==undefined)this.store.authSet(reasonKey,reason);
    reason=reason ?? this.store.authGet(reasonKey) ?? '';
    if(reason.length>350)await this.send(jid,{text:renderMessage('CATATAN ADMIN',[reason]),markup:proofKeyboard});
    const sent=await this.send(jid,{image:await readFile(new URL('../assets/menu-banner.png',import.meta.url)),assetKey:'menu-banner',caption:proofCaption(notice,reason),markup:proofKeyboard});
    this.store.authSet('proof-request:'+jid+':'+sent.id,{orderId:order.id});
    return sent;
  }
  async proofResult(jid, orderId, text) {
    this.store.authSet('proof-reason:'+orderId,null);
    return this.send(jid,{text:renderMessage('MAZY STORE · INFO',[text]),markup:mainKeyboard});
  }
  async text(jid, text, id, context = null) {
    if(!jid.startsWith('tg:'))return;
    if(context?.orderId && (jid===this.config.adminId && context.kind!=='menu' || context.role==='admin')) {
      this.store.enqueue(id,jid,{kind:'order_notice',text,context});return;
    }
    const html=text.length>4000;
    const parts=html ? telegramMarkdown(text,{template:true,empty:text}) : [text];
    parts.forEach((part,index)=>this.store.enqueue(`${id}:part${index}`,jid,{kind:'text',text:part,context,html}));
  }
  async orderNavigation(jid,text,orderId,audience,proofReason) {
    const admin=audience==='admin' || !audience && jid===this.config.adminId;
    const order=await this.api.order(orderId);
    if(!admin && isClaimMessage(text)) {
      text=order.status==='processing' && order.delivery_mode==='manual' && !order.supplier_id ? claimMessage(order,Boolean(this.support)) :
        renderMessage('MAZY STORE · PESANAN',['ID Pesanan: '+order.id+'\nStatus: '+orderStatus(order)]);
    }
    if(!admin && needsProof(order)){
      const reason=proofReason ?? text.match(/Catatan admin: ([\s\S]*?)(?:\n\n────────────────────|$)/)?.[1];
      return this.requestProof(jid,order,{reason});
    }
    if(!admin && ['cancelled','completed','refunded'].includes(order.status)){
      this.store.authSet('proof-reason:'+orderId,null);
      await this.retirePaymentCards(jid,order);
      if(this.support)return this.menus.create(jid,{buyer:order.buyer,route:'command',orderId:order.id,banner:false,question:text,
        options:[...this.support.orderOptions(order),{label:'Hubungi Admin',command:'/chat'},{label:'Katalog utama',command:'/menu'}]});
      return this.send(jid,{text,markup:mainKeyboard});
    }
    if(!admin) {
      if(order.payment_method==='autogopay')await this.retirePaymentCards(jid,order);
      const options = [
        ...(this.support?.orderOptions(order) || []),
        ...(order.status === 'refund_pending' && !order.refund_accepted ? [{label:'Setujui refund',buttonText:'Setujui refund',command:'/setujui'}] : []),
        ...(['awaiting_payment','awaiting_proof','review'].includes(order.status) ? [{label:'Batalkan pesanan',command:'/batal'}] : []),
        {label:'Pesanan saya',command:'/pesanan'}, {label:'Hubungi admin',command:'/chat'}, {label:'Katalog utama',command:'/menu'},
      ];
      return this.menus.create(jid,{buyer:order.buyer,route:'command',orderId:order.id,version:order.version,question:text.replace(/\/setujui[^\n]*/g,'Pilih Setujui refund pada menu.'),options});
    }
    text=text.replace(/^Status:.*$/gm,'Status: '+orderStatus(order));
    const question=text.split('\n').filter(line=>!/^\s*(Reply|\/(setujui|tolakbukti|batal|selesaikan|selesai|refund|lanjutkan))/.test(line)).join('\n');
    return this.menus.create(jid,{buyer:this.config.adminId,route:'order',orderId,status:order.status,version:order.version,question,options:await orderMenuActions(order,this.support)});
  }
  async payment(jid, order, id, menu = null) {
    const deadline=paymentDeadline(order);
    if(Date.now()>=deadline)return 'expired';
    if(order.payment_method==='autogopay'){
      if(order.cancel_requested)return 'cancelling';
      const p=await this.autoPayment.generate(order);
      const current=await this.api.order(order.id);
      if(current.status!=='awaiting_payment')return this.send(jid,{text:'Status pesanan berubah. Gunakan /pesanan.'});
      if(current.cancel_requested)return 'cancelling';
      const image=await renderQris(p.qr_string);
      if(Date.now()>=deadline)return 'expired';
      const sent=await this.menus.create(jid,menu,image);
      this.rememberPaymentCard('autogopay:cards:'+order.id,sent.id);
      return sent;
    }
    const version = createHash('sha256').update(this.config.qris).digest('hex');
    if (order.qris_version !== version) throw new Error('QRIS order berbeda dari konfigurasi sekarang. Hubungi admin.');
    const caption = menu?.question || renderMessage('MAZY STORE · PEMBAYARAN', [`ID: ${order.id}\nMerchant: ${this.config.merchant}\nTotal: ${money(order.total)}`, paymentDeadlineText(order), 'Setelah membayar, kirim foto bukti pembayaran.']);
    this.store.enqueue(id, jid, {kind:'qris',orderId:order.id,deadline,total:order.total,caption,menu:menu ? {...menu,banner:false} : null,context:null});
  }
  rememberPaymentCard(key,id){
    const ids=this.store.authGet(key) || [];
    this.store.authSet(key,[...new Set([...ids,id])].slice(-30));
  }
  async retirePaymentCards(jid,order,sourceCard){
    const cancelling=order.payment_method==='autogopay' && order.status==='awaiting_payment' && order.cancel_requested;
    if(order.buyer!==jid || !cancelling && order.status==='awaiting_payment' && Date.now()<paymentDeadline(order))return;
    const key=(order.payment_method==='autogopay'?'autogopay:cards:':'manual:qris:cards:')+order.id;
    const ids=new Set(this.store.authGet(key) || []);
    if(sourceCard?.kind==='photo' && sourceCard.id)ids.add(String(sourceCard.id));
    const remaining=[];
    for(const id of ids){
      try{await this.client.call('deleteMessage',{chat_id:telegramId(jid),message_id:Number(id)});}
      catch{
        // Telegram may refuse deletion of older messages. Remove payment buttons and mark the card obsolete.
        try{await this.client.call('editMessageCaption',{chat_id:telegramId(jid),message_id:Number(id),
          caption:cancelling?'Pembatalan QRIS sedang diproses. Jangan bayar kode ini.':'QRIS tidak berlaku lagi. Gunakan kartu status pesanan terbaru.',reply_markup:{inline_keyboard:[]}});}
        catch{remaining.push(id);}
      }
    }
    this.store.authSet(key,remaining.length ? remaining : null);
  }
  async image(jid, buffer, caption, context = null) {
    if (!this.client) throw new Error('Telegram belum tersambung.');
    const order = context?.orderId && jid === this.config.adminId ? await this.api.order(context.orderId) : null;
    const result = order
      ? await this.menus.create(jid,{buyer:this.config.adminId,route:'order',orderId:order.id,status:order.status,version:order.version,question:caption,options:await orderMenuActions(order,this.support)},buffer)
      : await this.send(jid, {image:buffer,caption});
    if (!result?.id) throw new Error('Pengiriman gambar belum terkonfirmasi.');
    if (context) this.store.enqueue('ref:' + result.id, jid, {context}, 'mapping', result.id);
    return result;
  }
  async drain() {
    if (this.draining || !this.client || Date.now()<this.blockedUntil) return;
    this.draining = true;
    try {
      this.store.releaseSupportAlbums();
      let job;
      while (this.client && (job = this.store.next() || (Date.now() >= this.nextBroadcastAt ? this.store.next('broadcast') : null))) {
        if(job.payload.kind==='ticket_close' || job.payload.kind==='support_copy' && job.payload.internal){
          this.store.setStatus(job.id,'retired');
          continue;
        }
        if(job.payload.kind==='support_receipt' && this.support?.chatSession(job.jid)?.id!==job.payload.sessionId){
          this.store.setStatus(job.id,'retired');
          continue;
        }
        if(job.payload.kind==='qris' && Date.now()>=job.payload.deadline){this.store.setStatus(job.id,'retired');continue;}
        if (job.status === 'broadcast') this.nextBroadcastAt = Date.now() + 100;
        if(['poll','menu'].includes(job.payload.kind) && job.payload.dependsOn && this.store.outboxStatus(job.payload.dependsOn)!=='sent'){this.store.setStatus(job.id,'retired');continue;}
        let content;
        try {
          if (job.payload.kind === 'broadcast_image') {
            const image = this.store.authGet(job.payload.mediaKey);
            if (!image) throw new Error('Gambar broadcast tidak tersedia.');
            content = {image:image.fileId || Buffer.from(image,'base64'),caption:job.payload.text,assetKey:job.payload.mediaKey,markup:job.payload.markup};
          } else if (job.payload.kind==='ticket_message') {
            const {text,image,threadId,markup,protectContent}=job.payload;
            content={text,image,threadId,markup,protectContent,standardMarkdown:true};
          } else content = job.payload.kind === 'qris'
            ? { image: await renderQris(generateDynamicQris(this.config.qris, job.payload.total, this.config.merchant)), caption: job.payload.caption }
            : { ...(job.payload.kind === 'delivery' ? deliveryMessage(job.payload.text) : {text:job.payload.text,html:job.payload.html}),markup:job.payload.markup };
          if(job.status==='broadcast')content.richMarkdown=content.text || content.caption || '';
        } catch { this.store.setStatus(job.id, 'uncertain'); continue; }
        this.store.setStatus(job.id, 'sending');
        try {
          if(job.payload.kind==='order_notice' && job.id.startsWith('payment-expiry-notice:')){
            const {orderId,buyer}=job.payload.context;
            if(this.store.authGet('payment-expiry-checkout:'+buyer)===orderId || !await this.paymentExpiry?.shouldSendNotice(orderId,buyer)){
              this.store.setStatus(job.id,'retired');
              continue;
            }
          }
          const forum=job.payload.kind==='ticket_message' && job.payload.threadId ? job.jid :
            job.payload.kind==='support_copy' ? (job.payload.from==='buyer'?job.jid:job.payload.sourceChat) : null;
          if(forum){
            if(forum!==this.support?.forumId || !isPrivateTicketForum(await this.client.call('getChat',{chat_id:forum}))) {
              this.store.setStatus(job.id,'uncertain');
              continue;
            }
          }
          if (job.payload.kind === 'delivery') {
            try { await this.api.delivery(job.payload.orderId,{mode:'start',part:job.payload.part}); }
            catch(error) {
              this.store.setStatus(job.id,error.status===409?'retired':'uncertain');
              continue;
            }
          }
          const sent = job.payload.kind==='support_copy' ? await this.support.deliver(job) : job.payload.kind==='qris' && job.payload.menu ? await this.menus.create(job.jid,job.payload.menu,content.image) : job.payload.kind==='order_notice' ? await this.orderNavigation(job.jid,job.payload.text,job.payload.context.orderId,job.payload.context.audience,job.payload.context.proofReason) : ['poll','menu'].includes(job.payload.kind) ? await this.menus.create(job.jid,job.payload.menu) : await this.send(job.jid, content, job.payload.waId);
          if (!sent?.id) throw new Error('No Telegram message id');
          if(job.payload.kind==='qris' && job.payload.orderId)this.rememberPaymentCard('manual:qris:cards:'+job.payload.orderId,sent.id);

          this.store.setStatus(job.id, job.payload.context ? 'mapping' : 'sent', sent.id);
          if(job.payload.kind==='delivery')await this.api.delivery(job.payload.orderId,{mode:'sent',waId:job.payload.waId});
        } catch(error) {
          if(error.retryAfter){
            this.blockedUntil=Date.now()+error.retryAfter;
            if(job.payload.kind==='delivery')await this.api.delivery(job.payload.orderId,{mode:'defer',waId:job.payload.waId});
            this.store.setStatus(job.id,job.status);break;
          }
          if(job.payload.kind==='support_copy' && error.status===400){
            this.store.setStatus(job.id,'blocked');
            await this.support?.reportCopyFailure(job);
            continue;
          }
          this.store.setStatus(job.id,error.blocked?'blocked':'uncertain');
          if(job.payload.kind==='delivery') {
            try {await this.api.delivery(job.payload.orderId,{mode:'uncertain',waId:job.payload.waId});}catch { /* D1 retains sending until the next inspection. */ }
          }
          if(!error.blocked)break;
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
