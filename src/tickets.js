import { identity, telegramId } from './telegram.js';

const ticketKey = id => 'ticket:record:'+id;
const buyerKey = buyer => 'ticket:buyer:'+buyer;
const activeKey = (buyer,kind,orderId) => `ticket:active:${buyer}:${kind}:${orderId || 'general'}`;
const replyKey = (chat,id) => `ticket:reply:${chat}:${id}`;
const label = ticket => ticket.kind==='claim' ? 'Klaim' : ticket.orderId ? 'Laporan' : 'Bantuan Umum';
const ticketTitle = ticket => `Tiket #${ticket.id} · ${label(ticket)}`;
const row = (text,callback_data) => [{text,callback_data}];
const ownedId = /^MZ-[A-Fa-f0-9]{16}$/;
const replyButton = ticket => row('Balas Tiket #'+ticket.id,'tk:reply:'+ticket.id);
const openState = ticket => ticket.status==='open';
export const isPrivateTicketForum = chat => chat?.type==='supergroup' && chat.is_forum && !chat.username && !chat.active_usernames?.length;

export function ticketForumFromLink(value) {
  if(/^-100[1-9]\d*$/.test(value))return value;
  const match=value.match(/^(?:https:\/\/)?t\.me\/c\/([1-9]\d*)\/[1-9]\d*(?:\/[1-9]\d*)?\/?(?:\?[^\s#]*)?$/i);
  return match ? '-100'+match[1] : null;
}

export async function verifyTicketForum(client,forumId) {
  const [chat,member]=await Promise.all([
    client.call('getChat',{chat_id:forumId}),
    client.call('getChatMember',{chat_id:forumId,user_id:client.me.id}),
  ]);
  if(!isPrivateTicketForum(chat) || !(member.status==='creator' || member.status==='administrator' && member.can_manage_topics)) {
    throw Object.assign(new Error('Gunakan supergrup privat dengan Topik aktif dan beri bot izin Kelola Topik.'),{code:'TICKET_SETUP'});
  }
}

export class SupportTickets {
  constructor(api,transport,local,config,testimonials) {
    Object.assign(this,{api,transport,local,config,testimonials,forumId:config.ticketForumId});
    this.opening=new Map();
  }

  orderOptions(order) {
    return [
      ...(order.status==='processing' && order.delivery_mode==='manual' ? [{label:'Klaim Pesanan',buttonText:'Klaim Pesanan',command:'/klaim'}] : []),
      {label:'Laporkan Masalah',buttonText:'Laporkan Masalah',command:'/lapor'},
    ];
  }

  get(id) { return this.local.authGet(ticketKey(id)); }
  existing(buyer,kind,orderId) { return this.get(this.local.authGet(activeKey(buyer,kind,orderId))); }
  ownedOrder(buyer,orderId) {
    if(!ownedId.test(orderId || ''))return null;
    return this.api.order(orderId).then(order=>order.buyer===buyer ? order : null,error=>{
      if(error.status===404)return null;
      throw error;
    });
  }
  send(jid,text,buttons=[],extra={}) {
    return this.transport.send(jid,{text,standardMarkdown:true,markup:{inline_keyboard:buttons},...extra});
  }
  enqueue(id,jid,text,buttons,extra={}) {
    this.local.enqueue('ticket:'+id,jid,{kind:'ticket_message',text,markup:{inline_keyboard:buttons},...extra});
  }
  hasOpen(buyer) {
    return (this.local.authGet(buyerKey(buyer)) || []).some(id=>{
      const ticket=this.get(id);
      return ticket?.forumId===this.forumId && openState(ticket);
    });
  }

  async list(buyer,page=0) {
    const ids=this.local.authGet(buyerKey(buyer)) || [];
    const items=ids.slice(page*10,page*10+10).map(id=>this.get(id)).filter(Boolean);
    const buttons=items.map(ticket=>row(`#${ticket.id} · ${label(ticket)} · ${ticket.orderId || 'Umum'} · ${openState(ticket)?'Aktif':'Selesai'}`,'tk:view:'+ticket.id));
    if(page>0)buttons.push(row('Tiket lebih baru','tk:list:'+(page-1)));
    if(ids.length>(page+1)*10)buttons.push(row('Tiket lebih lama','tk:list:'+(page+1)));
    buttons.push(row('Laporkan Masalah Pesanan','tk:orders:0'),row('Bantuan Umum','tk:report:general'));
    return this.send(buyer,'**Tiket Saya**\n\n'+(ids.length?'Pilih tiket untuk melihat status atau membalas.':'Belum ada tiket.'),buttons);
  }

  async chooseOrder(buyer,page=0) {
    const {items,hasNext}=await this.api.customerOrders(buyer,page*10);
    const buttons=items.map(order=>row(`${order.id} · ${[...order.product].slice(0,35).join('')}`,'tk:report:'+order.id));
    if(page>0)buttons.push(row('Pesanan lebih baru','tk:orders:'+(page-1)));
    if(hasNext)buttons.push(row('Pesanan lebih lama','tk:orders:'+(page+1)));
    buttons.push(row('Tiket Saya','tk:list:0'));
    return this.send(buyer,'**Laporkan Masalah**\n\n'+(items.length?'Pilih pesanan yang ingin dilaporkan.':'Belum ada pesanan. Gunakan Bantuan Umum dari Tiket Saya.'),buttons);
  }

  view(buyer,ticket) {
    const text=[`**${ticketTitle(ticket)}**`,ticket.orderId ? 'Pesanan: '+ticket.orderId:null,
      'Status: '+(openState(ticket)?'Aktif':'Selesai'),
      ...ticket.history.slice(-8).map(({from,text,photo})=>`${from==='admin'?'Admin':'Kamu'}: ${[...text].slice(0,300).join('')}${photo?' [Foto]':''}`),
    ].filter(Boolean).join('\n\n');
    return this.send(buyer,text,[...(openState(ticket)?[replyButton(ticket)]:[]),row('Tiket Saya','tk:list:0')]);
  }

  async prompt(chat,record,threadId) {
    const text=record.action==='report' ? 'Balas pesan ini dengan penjelasan atau foto masalahmu.' :
      `Balas pesan ini untuk mengirim teks atau foto ke ${threadId?'buyer':'admin'} di Tiket #${record.id}.`;
    const message=await this.transport.client.call('sendMessage',{
      chat_id:threadId?chat:telegramId(chat),message_thread_id:threadId,text,
      reply_markup:{force_reply:true,input_field_placeholder:'Tulis pesan atau kirim foto'},
    });
    this.local.authSet(replyKey(chat,message.message_id),{...record,threadId});
  }

  async startReport(buyer,target) {
    const order=target==='general' ? null : await this.ownedOrder(buyer,target);
    if(target!=='general' && !order)return this.send(buyer,'Pesanan tidak ditemukan.');
    const existing=this.existing(buyer,'report',order?.id);
    if(existing && openState(existing))return this.view(buyer,existing);
    return this.prompt(buyer,{action:'report',orderId:order?.id});
  }

  async claim(buyer,orderId,username) {
    const existing=this.existing(buyer,'claim',orderId);
    if(existing)return this.view(buyer,existing);
    const order=await this.ownedOrder(buyer,orderId);
    if(order?.status!=='processing' || order.delivery_mode!=='manual')return this.send(buyer,'Klaim tersedia untuk pesanan manual yang sudah siap diproses.');
    return this.view(buyer,await this.open(buyer,'claim',order,username));
  }

  open(buyer,kind,order,username) {
    const key=activeKey(buyer,kind,order?.id);
    const existing=this.local.authGet(key);
    const ticket=this.get(existing);
    if(ticket && (kind==='claim' || openState(ticket)))return Promise.resolve(ticket);
    if(this.opening.has(key))return this.opening.get(key);
    const task=this.createTopic(buyer,kind,order,key,username).finally(()=>this.opening.delete(key));
    this.opening.set(key,task);
    return task;
  }

  async createTopic(buyer,kind,order,key,username) {
    const client=this.transport.client;
    await verifyTicketForum(client,this.forumId);
    const id=String((this.local.authGet('ticket:last-id') || 0)+1);
    this.local.authSet('ticket:last-id',Number(id));
    const ticket={id,buyer,orderId:order?.id || null,kind,status:'open',forumId:this.forumId,history:[]};
    const account=/^[A-Za-z0-9_]{1,32}$/.test(username || '') ? '@'+username : 'ID '+telegramId(buyer);
    const name=(kind==='claim'?'Claim':'Chat')+' - '+account;
    const topic=await client.call('createForumTopic',{chat_id:this.forumId,name});
    ticket.threadId=topic.message_thread_id;
    this.local.transaction(()=>{
      this.local.authSet(ticketKey(id),ticket);
      this.local.authSet(key,id);
      this.local.authSet(buyerKey(buyer),[id,...(this.local.authGet(buyerKey(buyer)) || [])]);
      const text=[`**${ticketTitle(ticket)}**`,order ? `Pesanan: ${order.id}\nProduk: ${order.product}\nVarian: ${order.variant}\nJumlah: ${order.quantity}`:null,
        'Gunakan tombol Balas Buyer untuk mengirim pesan ke buyer. Pesan biasa di topik ini menjadi catatan internal.'].filter(Boolean).join('\n\n');
      this.enqueue('header:'+id,this.forumId,text,[row('Balas Buyer','tk:adminreply:'+id),row(kind==='claim'?'Tandai Selesai':'Tutup Tiket','tk:close:'+id)],{threadId:ticket.threadId,protectContent:true});
    });
    return ticket;
  }

  relay(updateId,ticket,message,from) {
    const job='message:'+updateId;
    if(this.local.outboxStatus('ticket:'+job))return;
    const text=(message.text || message.caption || '').trim();
    const image=message.photo?.at(-1)?.file_id;
    const intro=`**${ticketTitle(ticket)}**\n${from==='admin'?'Admin':'Buyer'}${text?'\n\n'+text:''}`;
    this.local.transaction(()=>{
      this.local.authSet(ticketKey(ticket.id),{...ticket,history:[...ticket.history,{from,text,photo:Boolean(image)}].slice(-20)});
      if(from==='admin')this.enqueue(job,ticket.buyer,intro,[replyButton(ticket)],{image});
      else this.enqueue(job,ticket.forumId,intro,[],{threadId:ticket.threadId,image,protectContent:true});
    });
  }

  async handleBuyer(update,buyer) {
    const callback=update.callback_query;
    if(callback?.data?.startsWith('tk:')) {
      const [,action,target]=callback.data.split(':');
      if(action==='list' || action==='orders') {
        const page=Number(target);
        if(Number.isSafeInteger(page) && page>=0 && page<=100000)await (action==='list'?this.list(buyer,page):this.chooseOrder(buyer,page));
      } else if(action==='report')await this.startReport(buyer,target);
      else if(action==='view' || action==='reply') {
        const ticket=this.get(target);
        if(ticket?.buyer!==buyer)await this.send(buyer,'Tiket tidak tersedia.');
        else if(action==='view' || !openState(ticket))await this.view(buyer,ticket);
        else await this.prompt(buyer,{action:'reply',id:ticket.id});
      }
      return true;
    }
    const message=update.message;
    if(/^\s*\/\w+/.test(message?.text || ''))return false;
    const quoted=message?.reply_to_message?.message_id;
    const reference=quoted && this.local.authGet(replyKey(buyer,quoted));
    if(!reference)return false;
    if(!message.text?.trim() && !message.photo?.length) {
      await this.send(buyer,'Balas pesan instruksi dengan teks atau foto.');
      return true;
    }
    let ticket;
    if(reference.action==='report') {
      const order=reference.orderId ? await this.ownedOrder(buyer,reference.orderId) : null;
      if(reference.orderId && !order){await this.send(buyer,'Pesanan tidak ditemukan.');return true;}
      ticket=await this.open(buyer,'report',order,message.from?.username);
      this.local.authSet(replyKey(buyer,quoted),{action:'reply',id:ticket.id});
    } else ticket=this.get(reference.id);
    if(ticket?.buyer!==buyer || ticket.forumId!==this.forumId || !openState(ticket)) {
      await this.send(buyer,'Tiket ini sudah selesai atau tidak tersedia.',[row('Tiket Saya','tk:list:0')]);
      return true;
    }
    this.relay(update.update_id,ticket,message,'buyer');
    await this.send(buyer,`Pesan untuk Tiket #${ticket.id} masuk antrean. Balasan admin akan muncul di chat ini.`,[replyButton(ticket)]);
    return true;
  }

  async handleForum(update) {
    const callback=update.callback_query, message=callback?.message || update.message;
    const sender=callback?.from || message?.from;
    if(!sender || sender.is_bot || identity(sender.id)!==this.config.adminId || message.sender_chat && !callback)return;
    const quoted=message.reply_to_message?.message_id;
    const reference=!callback && quoted && this.local.authGet(replyKey(this.forumId,quoted));
    const [,action,id]=callback?.data?.split(':') || [];
    if(callback && !callback.data?.startsWith('tk:') || !callback && !reference)return;
    const ticket=this.get(callback?id:reference.id);
    if(!ticket || ticket.forumId!==this.forumId || ticket.threadId!==message.message_thread_id)return;
    const extra={threadId:ticket.threadId,protectContent:true};
    if(!openState(ticket))return this.send(this.forumId,`Tiket #${ticket.id} sudah selesai.`,[],extra);
    if(action==='adminreply')return this.prompt(this.forumId,{action:'reply',id:ticket.id},ticket.threadId);
    if(action==='close')return this.send(this.forumId,ticket.kind==='claim'?'Barang sudah diserahkan kepada buyer?':'Tutup tiket ini?',[row('Ya, Selesaikan','tk:confirm:'+ticket.id)],extra);
    if(action==='confirm')return this.close(ticket);
    if(!reference)return;
    if(!message.text?.trim() && !message.photo?.length)return this.send(this.forumId,'Balas instruksi bot dengan teks atau foto.',[],extra);
    this.relay(update.update_id,ticket,message,'admin');
    return this.send(this.forumId,`Balasan Tiket #${ticket.id} masuk antrean untuk buyer.`,[],extra);
  }

  async close(ticket) {
    let completed;
    if(ticket.kind==='claim') {
      const order=await this.ownedOrder(ticket.buyer,ticket.orderId);
      if(order?.status==='processing' && order.delivery_mode==='manual') {
        completed=await this.api.action(order.id,{action:'complete',actor:'admin',expectedVersion:order.version,key:'ticket:complete:'+ticket.id});
      } else if(!['completed','cancelled','refunded'].includes(order?.status)) {
        return this.send(this.forumId,'Status pesanan belum mendukung penyelesaian klaim.',[],{threadId:ticket.threadId});
      }
    }
    this.local.transaction(()=>{
      this.local.authSet(ticketKey(ticket.id),{...ticket,status:'closed'});
      const message=`**${ticketTitle(ticket)}**\n\nTiket selesai.${completed?' Pesanan '+completed.id+' sudah ditandai selesai.':''}`;
      this.enqueue('closed:buyer:'+ticket.id,ticket.buyer,message,[row('Tiket Saya','tk:list:0')]);
      this.enqueue('closed:forum:'+ticket.id,ticket.forumId,message,[],{threadId:ticket.threadId,protectContent:true});
      this.local.enqueue('ticket:close-topic:'+ticket.id,ticket.forumId,{kind:'ticket_close',threadId:ticket.threadId});
    });
    if(completed) {
      const result=await this.testimonials.post(completed);
      if(result.status!=='disabled')await this.transport.text(this.config.adminId,result.message,'ticket:testimoni:'+ticket.id);
    }
  }
}
