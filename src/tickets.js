import { randomUUID } from 'node:crypto';
import { executeOrderAction, notifyOrderAction, orderActions } from './admin/actions.js';
import { money, orderStatus } from './admin/render.js';
import { identity, literal, mainKeyboard, telegramId, telegramProfile } from './telegram.js';

const row = (text,callback_data) => [{text,callback_data}];
const orderIdPattern = /^MZ-[A-Fa-f0-9]{16}$/;
const commandPattern = /^\s*\/([a-z_]+)(?:@([a-z0-9_]+))?(?=\s|$)/i;
const replyMarkup = {inline_keyboard:[row('Balas','sc:reply')]};
const reopenMarkup = {inline_keyboard:[row('Buka Sesi Chat Dengan Admin','sc:open'),...replyMarkup.inline_keyboard]};
const endChatLabel = 'Akhiri Sesi Chat';
const receiptInterval = 2500;
export const chatSessionKeyboard = {is_persistent:true,resize_keyboard:true,keyboard:[[{text:endChatLabel,style:'danger'}]]};

const profileUsername = profile => /^[A-Za-z0-9_]{1,32}$/.test(profile?.username || '') ? '@'+profile.username : '';
const profileTopicName = profile => [...(profile?.name?.replace(/\s+/gu,' ').trim() || profileUsername(profile))].slice(0,128).join('');

export const isPrivateTicketForum = chat => chat?.type==='supergroup' && chat.is_forum && !chat.username && !chat.active_usernames?.length;

export function ticketForumFromLink(value) {
  const match=value.trim().match(/^(?:https:\/\/)?t\.me\/(?:\+|joinchat\/)([A-Za-z0-9_-]+)\/?(?:\?[^\s#]*)?$/i);
  return match?.[1] || null;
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

  key(type,id) { return `support:${this.forumId}:${type}:${id}`; }
  buyerTopic(buyer) { return this.local.authGet(this.key('buyer',buyer)); }
  topicUrl(topic) {
    return `https://t.me/c/${this.forumId.slice(4)}/${topic.threadId}`;
  }
  async checkedTopicUrl(buyer) {
    const topic=this.buyerTopic(buyer);
    if(!topic?.name)return null;
    try {
      // Telegram has no Bot API read endpoint for a topic. Reapplying its name checks the ID without posting.
      await this.renameTopic(topic.threadId,topic.name,4000);
      this.ensureTopicShortcuts(topic);
      return this.topicUrl(topic);
    } catch {
      return null;
    }
  }
  async openAdminTopic(buyer) {
    const current=this.buyerTopic(buyer);
    const profile=current?.name ? undefined : (await this.api.customer(buyer)).session?.profile;
    const topic=await this.prepareTopic(buyer,profile);
    this.ensureTopicShortcuts(topic);
    return this.topicUrl(topic);
  }
  send(jid,text,buttons=[],threadId) {
    return this.transport.send(jid,{text,standardMarkdown:true,markup:{inline_keyboard:buttons},threadId,protectContent:Boolean(threadId)});
  }
  forum(topic,text,buttons=[]) { return this.send(this.forumId,text,buttons,topic.threadId); }
  enqueueForum(id,topic,text,buttons=[]) {
    this.local.enqueue(id,this.forumId,{kind:'ticket_message',text,markup:{inline_keyboard:buttons},threadId:topic.threadId,protectContent:true});
  }

  contactButton(buyer) {
    return {text:'Hubungi Buyer',url:'tg://user?id='+telegramId(buyer)};
  }
  ensureTopicShortcuts(topic,intro) {
    const key=this.key('shortcuts',topic.threadId);
    this.local.transaction(()=>{
      if(this.local.authGet(key))return;
      this.enqueueForum(key,topic,intro || '**Pintasan Buyer**',[
        [this.contactButton(topic.buyer),{text:'Lihat Pesanan',callback_data:'sc:orders:0'}],
      ]);
      this.local.authSet(key,true);
    });
  }

  orderOptions(order) {
    return [
      ...(order.status==='processing' && order.delivery_mode==='manual' ? [{label:'Klaim Pesanan',buttonText:'Klaim Pesanan',command:'/klaim'}] : []),
      {label:'Laporkan Masalah',buttonText:'Laporkan Masalah',command:'/lapor'},
    ];
  }
  async ownedOrder(buyer,id) {
    if(!orderIdPattern.test(id || ''))return null;
    try {
      const order=await this.api.order(id);
      return order.buyer===buyer ? order : null;
    } catch(error) {
      if(error.status===404)return null;
      throw error;
    }
  }

  saveTopic(topic) {
    this.local.transaction(()=>{
      const previous=this.buyerTopic(topic.buyer);
      if(previous && previous.threadId!==topic.threadId)this.local.authSet(this.key('topic',previous.threadId),null);
      this.local.authSet(this.key('buyer',topic.buyer),topic);
      this.local.authSet(this.key('topic',topic.threadId),topic.buyer);
    });
  }
  legacyTopic(buyer) {
    const topics=(this.local.authGet('ticket:buyer:'+buyer) || [])
      .map(id=>this.local.authGet('ticket:record:'+id))
      .filter(ticket=>ticket?.forumId===this.forumId && ticket.threadId);
    return topics.find(ticket=>ticket.status==='open') || topics[0];
  }
  async topicForAdmin(threadId) {
    const buyer=this.local.authGet(this.key('topic',threadId));
    if(buyer)return this.buyerTopic(buyer);
    if(!this.legacyThreads){
      this.legacyThreads=new Map();
      const buyers=new Set();
      for(let id=Number(this.local.authGet('ticket:last-id') || 0);id>0;id--){
        const ticket=this.local.authGet('ticket:record:'+id);
        if(ticket?.forumId===this.forumId)buyers.add(ticket.buyer);
      }
      for(const owner of buyers){
        const legacy=this.legacyTopic(owner);
        if(legacy)this.legacyThreads.set(legacy.threadId,owner);
      }
    }
    const owner=this.legacyThreads.get(threadId);
    if(owner && !this.buyerTopic(owner))return this.prepareTopic(owner);
  }
  prepareTopic(buyer,profile) {
    if(this.opening.has(buyer))return this.opening.get(buyer);
    const task=this.ensureTopic(buyer,profile).finally(()=>this.opening.delete(buyer));
    this.opening.set(buyer,task);
    return task;
  }
  async ensureTopic(buyer,profile) {
    const current=this.buyerTopic(buyer);
    const username=profileUsername(profile);
    const name=profileTopicName(profile) || current?.name || 'ID '+telegramId(buyer);
    const client=this.transport.client;
    await verifyTicketForum(client,this.forumId);
    if(current){
      try {
        await this.renameTopic(current.threadId,name);
        const topic={...current,name};
        if(current.name!==name)this.saveTopic(topic);
        return topic;
      } catch(error) {
        if(!error.topicMissing)throw error;
      }
    }
    const legacy=this.legacyTopic(buyer);
    let threadId=!current ? legacy?.threadId : undefined;
    if(threadId){
      try {
        if(legacy.status==='closed')await client.call('reopenForumTopic',{chat_id:this.forumId,message_thread_id:threadId})
          .catch(error=>{if(!error.topicNotModified)throw error;});
        await this.renameTopic(threadId,name);
      } catch(error) {
        if(!error.topicMissing)throw error;
        threadId=null;
      }
    }
    if(!threadId){
      const topic=await client.call('createForumTopic',{chat_id:this.forumId,name});
      threadId=topic.message_thread_id;
    }
    const topic={buyer,threadId,name};
    this.saveTopic(topic);
    const identityLine=[name!=='ID '+telegramId(buyer) && literal(name),username && username!==name && literal(username),'ID '+telegramId(buyer)].filter(Boolean).join(' · ');
    this.ensureTopicShortcuts(topic,`**Chat Buyer**\n\n${identityLine}\n\nKetik di topik ini untuk membalas buyer. Awali teks atau caption dengan /catatan untuk menyimpannya di grup. Gunakan /hubungi atau /pesanan di topik ini.`);
    if(current){
      const customer=await this.api.customer(buyer).catch(()=>null);
      const order=customer?.order;
      if(order?.buyer===buyer && order.status==='processing' && order.delivery_mode==='manual' &&
        this.local.authGet(this.key('claim',order.id))?.threadId===current.threadId)this.cardForClaim(topic,order);
    }
    return topic;
  }

  async renameTopic(threadId,name,timeout) {
    await this.transport.client.call('editForumTopic',{chat_id:this.forumId,message_thread_id:threadId,name},timeout)
      .catch(error=>{if(!error.topicNotModified)throw error;});
  }

  async sendBuyerChat(topic,text) {
    const {buyer,threadId}=topic;
    const sent=await this.send(buyer,text,replyMarkup.inline_keyboard);
    this.local.authSet(this.key('reply',buyer+':'+sent.id),{buyer,threadId});
    return sent;
  }

  async openChat(buyer,profile) {
    const topic=await this.prepareTopic(buyer,profile);
    const sent=await this.transport.send(buyer,{
      text:'**Sesi chat dengan admin aktif**\n\nPesan yang kamu kirim di sini akan diteruskan ke admin. Tekan **Akhiri Sesi Chat** untuk kembali ke menu.',
      standardMarkdown:true,markup:chatSessionKeyboard,
    });
    this.local.transaction(()=>{
      const key=this.key('chat-session',buyer);
      if(!this.chatSession(buyer))this.local.authSet(key,{id:randomUUID()});
      this.local.authSet(this.key('reply',buyer+':'+sent.id),{buyer,threadId:topic.threadId});
    });
    return sent;
  }
  chatSession(buyer) { return this.local.authGet(this.key('chat-session',buyer)); }
  sessionNotice(buyer,session) {
    return this.send(buyer,'Sesi chat dengan admin masih aktif. Akhiri sesi untuk membuka menu.',[
      row(endChatLabel,'sc:end:'+session.id),
      row('Akhiri Sesi Chat & Buka Katalog','sc:catalog:'+session.id),
    ]);
  }
  async endChat(buyer) {
    await this.transport.client.call('sendMessage',{
      chat_id:telegramId(buyer),text:'Sesi chat dengan admin sudah berakhir.',reply_markup:mainKeyboard,
    });
    this.local.authSet(this.key('chat-session',buyer),null);
  }
  enqueueChatReceipt(job,buyer) {
    const session=this.chatSession(buyer);
    if(!session || session.id!==job.payload.sessionId)return;
    const now=Date.now();
    const newBurst=now-(session.lastDeliveredAt || 0)>=receiptInterval;
    this.local.authSet(this.key('chat-session',buyer),{...session,lastDeliveredAt:now});
    if(newBurst)this.local.enqueue(this.key('receipt',job.id),buyer,{
      kind:'support_receipt',sessionId:session.id,text:'✅ Pesan diteruskan ke admin',
      markup:{inline_keyboard:[row(endChatLabel,'sc:end:'+session.id)]},
    });
  }
  async chooseOrder(buyer,page=0) {
    const {items,hasNext}=await this.api.customerOrders(buyer,page*10);
    const buttons=items.map(order=>row(`${order.id} · ${[...order.product].slice(0,35).join('')}`,'sc:report:'+order.id));
    if(page>0)buttons.push(row('Pesanan lebih baru','sc:orders:'+(page-1)));
    if(hasNext)buttons.push(row('Pesanan lebih lama','sc:orders:'+(page+1)));
    buttons.push(row('Hubungi Admin','sc:open'));
    return this.send(buyer,'**Laporkan Masalah**\n\n'+(items.length?'Pilih pesanan yang ingin dilaporkan.':'Belum ada pesanan.'),buttons);
  }
  async startReport(buyer,target,profile,requestId) {
    const order=await this.ownedOrder(buyer,target);
    if(!order)return this.send(buyer,'Pesanan tidak ditemukan.');
    const topic=await this.prepareTopic(buyer,profile);
    this.enqueueForum(this.key('report',requestId),topic,`**Laporan Pesanan**\n\n${this.orderDetails(order)}`);
    return this.sendBuyerChat(topic,`**Laporan ${order.id}**\n\nTekan **Balas** atau reply pesan ini untuk menjelaskan masalahnya.`);
  }
  orderDetails(order) {
    return `Pesanan ${order.id}\nProduk ${literal(order.product)}\nVarian ${literal(order.variant)}\nJumlah ${order.quantity}\nTotal ${money(order.total)}\nStatus ${orderStatus(order)}`;
  }
  async claim(buyer,id,profile) {
    const order=await this.ownedOrder(buyer,id);
    if(order?.status!=='processing' || order.delivery_mode!=='manual')return this.send(buyer,'Klaim tersedia untuk pesanan manual yang berstatus Diproses.');
    const topic=await this.prepareTopic(buyer,profile);
    this.cardForClaim(topic,order);
    return this.sendBuyerChat(topic,`**Klaim ${order.id}**\n\nKlaim masuk ke antrean admin. Tekan **Balas** atau reply pesan ini untuk chat dengan admin.`);
  }
  cardForClaim(topic,order) {
    const buttons=[row('Tandai Pesanan Selesai','sc:complete:'+order.id)];
    if(orderActions(order).some(action=>action.id==='refund'))buttons.push(row('Tawarkan Refund','sc:refund:'+order.id));
    const claimKey=this.key('claim',order.id);
    this.local.transaction(()=>{
      if(this.local.authGet(claimKey)?.threadId===topic.threadId)return;
      this.enqueueForum(claimKey+':'+topic.threadId,topic,`**Klaim Pesanan**\n\n${this.orderDetails(order)}`,buttons);
      this.local.authSet(claimKey,{buyer:topic.buyer,threadId:topic.threadId});
    });
  }

  async promptReply(callback,buyer,reference) {
    const client=this.transport.client;
    const messageId=callback.message.message_id;
    const promptKey=this.key('prompt-for',buyer+':'+messageId);
    const previous=this.local.authGet(promptKey);
    const sent=await client.call('sendMessage',{
      chat_id:telegramId(buyer),text:'Balas admin',
      reply_parameters:{message_id:messageId,allow_sending_without_reply:true},
      reply_markup:{force_reply:true,input_field_placeholder:'Balas admin'},
    });
    this.local.transaction(()=>{
      this.local.authSet(promptKey,sent.message_id);
      this.local.authSet(this.key('reply',buyer+':'+sent.message_id),{...reference,promptId:sent.message_id,messageId});
    });
    if(previous)await this.deletePrompt(buyer,previous);
  }
  async deletePrompt(buyer,id) {
    await this.transport.client.call('deleteMessage',{chat_id:telegramId(buyer),message_id:id}).catch(()=>{});
  }

  albumKey(message) {
    if(message.media_group_id)return this.key('album',message.chat.id+':'+message.media_group_id);
  }

  relay(updateId,topic,message,from,reference,internal=false,sessionId) {
    const incoming=from==='buyer';
    const jid=incoming ? this.forumId : topic.buyer;
    const payload={kind:'support_copy',topic,from,sourceChat:String(message.chat.id),ids:[message.message_id],replyTo:reference?.id,internal,sessionId};
    const album=this.albumKey(message);
    if(album && this.local.appendSupportAlbum(album,jid,payload))return;
    if(!internal)this.local.enqueue(this.key('copy',updateId),jid,payload);
  }
  async deliver(job) {
    const {topic:originalTopic,from,sourceChat,ids,replyTo,album}=job.payload;
    const incoming=from==='buyer';
    let topic=incoming ? this.buyerTopic(originalTopic.buyer) || originalTopic : originalTopic;
    const to=incoming ? this.forumId : telegramId(topic.buyer);
    const client=this.transport.client;
    const markup=incoming ? undefined : this.chatSession(topic.buyer) ? replyMarkup : reopenMarkup;
    const copy = async () => {
      const options={chat_id:to,from_chat_id:sourceChat,message_thread_id:incoming?topic.threadId:undefined,protect_content:incoming || undefined};
      if(album)return client.call('copyMessages',{...options,message_ids:ids});
      const reply=replyTo && topic.threadId===originalTopic.threadId ? {message_id:replyTo,allow_sending_without_reply:true} : undefined;
      return [await client.call('copyMessage',{...options,message_id:ids[0],reply_parameters:reply,reply_markup:markup})];
    };
    let copies;
    try { copies=await copy(); }
    catch(error) {
      if(!incoming || !error.topicMissing)throw error;
      const replacement=await this.prepareTopic(topic.buyer);
      if(replacement.threadId===topic.threadId)throw error;
      topic=replacement;
      copies=await copy();
    }
    if(copies.length!==ids.length) {
      const error=Object.assign(new Error('Telegram tidak bisa menyalin seluruh pesan.'),{status:400});
      if(!copies.length)throw error;
      await this.reportCopyFailure(job,'Sebagian isi album tidak dapat diteruskan oleh Telegram.');
    }
    const last=copies.at(-1).message_id;
    this.local.transaction(()=>{
      for(let index=0;index<copies.length;index++){
        const copied=copies[index].message_id;
        // A partial album response does not identify which source items Telegram skipped.
        const original=copies.length===ids.length ? ids[index] : undefined;
        this.local.authSet(this.key('reply',job.jid+':'+copied),{buyer:topic.buyer,threadId:topic.threadId,id:original});
        if(original)this.local.authSet(this.key('reply',(incoming?topic.buyer:this.forumId)+':'+original),{buyer:topic.buyer,threadId:topic.threadId,id:copied});
      }
      if(incoming && job.payload.sessionId && copies.length===ids.length)this.enqueueChatReceipt(job,topic.buyer);
    });
    if(album && markup)await client.call('editMessageReplyMarkup',{chat_id:to,message_id:last,reply_markup:markup}).catch(async ()=>{
      if(!this.chatSession(topic.buyer))await this.send(topic.buyer,'Admin mengirim pesan.',[reopenMarkup.inline_keyboard[0]]).catch(()=>{});
    });
    return {id:String(last)};
  }
  async reportCopyFailure(job,text='Pesan ini tidak dapat diteruskan oleh Telegram.') {
    const {from,topic,ids,sourceChat}=job.payload;
    await this.transport.client.call('sendMessage',{
      chat_id:sourceChat,text,message_thread_id:from==='admin'?topic.threadId:undefined,
      reply_parameters:{message_id:ids[0],allow_sending_without_reply:true},
    }).catch(()=>{});
  }

  async handleBuyer(update,buyer,normalizedText) {
    const session=this.chatSession(buyer);
    const callback=update.callback_query;
    if(callback) {
      const [prefix,action,target]=(callback.data || '').split(':');
      if(prefix==='sc' && ['end','catalog'].includes(action)){
        if(!session || target!==session.id)return true;
        await this.endChat(buyer);
        return action==='catalog' ? 'catalog' : true;
      }
      if(session && !(prefix==='sc' && ['reply','open'].includes(action))){
        await this.sessionNotice(buyer,session);
        return true;
      }
      if(prefix!=='sc' && prefix!=='tk')return false;
      const profile=telegramProfile(callback.from);
      const sourceId=callback.message.message_id;
      if(prefix==='sc' && action==='reply'){
        const reference=this.local.authGet(this.key('reply',buyer+':'+sourceId));
        if(reference?.buyer===buyer)await this.promptReply(callback,buyer,reference);
      } else if(action==='orders' && /^\d{1,5}$/.test(target))await this.chooseOrder(buyer,Number(target));
      else if(action==='report' && target!=='general')await this.startReport(buyer,target,profile,update.update_id);
      else if(action==='open' || prefix==='tk'){
        const legacy=['reply','view'].includes(action) ? this.local.authGet('ticket:record:'+target) : null;
        if(!['reply','view'].includes(action) || legacy?.buyer===buyer)await this.openChat(buyer,profile);
      }
      return true;
    }
    const message=update.message;
    if(!message || message.is_automatic_forward)return false;
    const quoted=message.reply_to_message?.message_id;
    const raw=(message.text || '').trim();
    const command=commandPattern.exec(raw);
    if(session && raw===endChatLabel){
      await this.endChat(buyer);
      return true;
    }
    const keyboardAction=message.text && !quoted && normalizedText && normalizedText!==raw && /^\/(menu|pesanan|chat|batal)$/.test(normalizedText);
    const proofReply=quoted && this.local.authGet(`proof-request:${buyer}:${quoted}`);
    if(session && (command || keyboardAction || proofReply)){
      if(command?.[1].toLowerCase()==='chat' || keyboardAction && normalizedText==='/chat'){
        await this.openChat(buyer,telegramProfile(message.from));
      } else await this.sessionNotice(buyer,session);
      return true;
    }
    if(command || proofReply)return false;
    const reference=quoted && this.local.authGet(this.key('reply',buyer+':'+quoted));
    const oldRef=quoted && !reference && this.local.authGet(`ticket:reply:${buyer}:${quoted}`);
    const oldTicket=oldRef?.id && this.local.authGet('ticket:record:'+oldRef.id);
    const legacyReply=oldTicket?.buyer===buyer && oldTicket.forumId===this.forumId || oldRef?.action==='report';
    const album=this.albumKey(message);
    if(!session && reference?.buyer!==buyer && !legacyReply && !(album && this.local.outboxStatus(album)))return false;
    if(!message.message_id || !hasContent(message))return false;
    if(oldRef?.action==='report' && oldRef.orderId && !await this.ownedOrder(buyer,oldRef.orderId))return false;
    const profile=telegramProfile(message.from);
    const current=this.buyerTopic(buyer);
    const topic=current || await this.prepareTopic(buyer,profile);
    this.relay(update.update_id,topic,message,'buyer',reference?.threadId===topic.threadId?reference:null,false,session?.id);
    if(reference?.promptId)await this.deletePrompt(buyer,reference.promptId);
    const latestName=profileTopicName(profile);
    if(current && latestName && latestName!==current.name){
      // Relay first. A failed rename can be retried on the next message.
      await this.prepareTopic(buyer,profile).catch(()=>{});
    }
    return true;
  }

  async forumOrders(topic,page=0) {
    const {items,hasNext}=await this.api.customerOrders(topic.buyer,page*10);
    const buttons=[];
    if(page)buttons.push(row('Lebih baru','sc:orders:'+(page-1)));
    if(hasNext)buttons.push(row('Lebih lama','sc:orders:'+(page+1)));
    const orders=items.map(order=>`${order.id} · ${orderStatus(order)} · ${money(order.total)}\n${literal(order.product)} / ${literal(order.variant)}`);
    return this.forum(topic,'**Riwayat Pesanan**\n\n'+(orders.join('\n\n') || 'Buyer belum memiliki pesanan.'),buttons);
  }
  async handleForum(update) {
    const callback=update.callback_query;
    const message=callback?.message || update.message;
    const sender=callback?.from || message?.from;
    if(!sender || sender.is_bot || identity(sender.id)!==this.config.adminId || !callback && message.sender_chat)return;
    const threadId=message.message_thread_id;
    if(!threadId)return;
    const client=this.transport.client;
    const topic=await this.topicForAdmin(threadId);
    if(topic?.threadId!==threadId)return;
    const {buyer}=topic;
    if(callback) {
      if(!isPrivateTicketForum(await client.call('getChat',{chat_id:this.forumId})))return;
      const [prefix,action,target,version]=callback.data?.split(':') || [];
      if(prefix==='sc' && action==='orders' && /^\d{1,5}$/.test(target))return this.forumOrders(topic,Number(target));
      if(prefix==='sc' && ['complete','confirm','refund'].includes(action))return this.claimAction(topic,action,target,version);
      if(prefix==='tk' && ['close','confirm'].includes(action)){
        const ticket=this.local.authGet('ticket:record:'+target);
        if(ticket?.kind!=='claim' || ticket.buyer!==buyer || ticket.forumId!==this.forumId || ticket.threadId!==threadId)return;
        const order=await this.ownedOrder(buyer,ticket.orderId);
        if(order?.status==='processing' && order.delivery_mode==='manual')this.cardForClaim(topic,order);
      }
      return;
    }
    const text=message.text || message.caption || '';
    const command=text.match(commandPattern);
    const ours=command && (!command[2] || command[2].toLowerCase()===client.me.username?.toLowerCase());
    const action=ours && command[1].toLowerCase();
    if(action==='catatan'){
      if(message.media_group_id)this.relay(update.update_id,topic,message,'admin',null,true);
      return;
    }
    if(action && !isPrivateTicketForum(await client.call('getChat',{chat_id:this.forumId})))return;
    if(action==='hubungi')return this.forum(topic,'Buka chat Telegram langsung dengan buyer.',[[this.contactButton(buyer)]]);
    if(action==='pesanan')return this.forumOrders(topic);
    if(command)return;
    const quoted=message.reply_to_message?.message_id;
    const refund=quoted && this.local.authGet(this.key('refund',quoted));
    if(refund?.threadId===threadId) {
      if(!isPrivateTicketForum(await client.call('getChat',{chat_id:this.forumId})))return;
      const reason=(message.text || '').trim();
      if(!reason || reason.length>300)return this.forum(topic,'Balas permintaan refund dengan alasan dalam teks, maksimal 300 karakter.');
      return this.claimAction(topic,'offer',refund.orderId,String(refund.version),reason);
    }
    if(hasContent(message)){
      const reference=quoted && this.local.authGet(this.key('reply',this.forumId+':'+quoted));
      this.relay(update.update_id,topic,message,'admin',reference?.buyer===buyer && reference.threadId===threadId ? reference : null);
    }
  }

  async claimAction(topic,action,id,version,reason) {
    const claim=this.local.authGet(this.key('claim',id));
    if(claim?.buyer!==topic.buyer || claim.threadId!==topic.threadId)return;
    const order=await this.ownedOrder(topic.buyer,id);
    const updatedAction=['refund','offer'].includes(action)?'refund':'complete';
    if(order?.status!=='processing' || order.delivery_mode!=='manual' || !orderActions(order).some(choice=>choice.id===updatedAction)){
      return this.forum(topic,'Tindakan ini sudah tidak tersedia untuk pesanan '+id+'. Gunakan /pesanan untuk melihat statusnya.');
    }
    if(action==='complete')return this.forum(topic,'Barang untuk **'+id+'** sudah diserahkan ke buyer?',[
      row('Ya, Tandai Selesai',`sc:confirm:${id}:${order.version}`),
    ]);
    if(action==='refund'){
      const prompt=await this.transport.client.call('sendMessage',{
        chat_id:this.forumId,message_thread_id:topic.threadId,text:`Balas pesan ini dengan alasan refund untuk ${id}.`,
        reply_markup:{force_reply:true},protect_content:true,
      });
      this.local.authSet(this.key('refund',prompt.message_id),{threadId:topic.threadId,orderId:id,version:order.version});
      return;
    }
    if(String(order.version)!==version)return this.forum(topic,'Data pesanan berubah. Buka kembali tindakan dari kartu klaim.');
    const pending={action:updatedAction,key:`support:${updatedAction}:${id}:${version}`,version:order.version,reason};
    let updated;
    try { updated=await executeOrderAction(this.api,order,pending,this.transport.autoPayment); }
    catch(error) {
      if(error.status===409)return this.forum(topic,'Status pesanan berubah. Gunakan /pesanan untuk melihat status terbaru.');
      throw error;
    }
    await notifyOrderAction(updated,pending,(jid,text,context)=>this.transport.text(jid,text,pending.key+':notice',context),true);
    await this.forum(topic,`**${id}**\n\n${updatedAction==='refund'?'Penawaran refund dikirim ke buyer.':'Pesanan ditandai selesai.'}`);
    if(updatedAction==='complete'){
      const result=await this.testimonials.post(updated);
      if(result.status!=='disabled')await this.transport.text(this.config.adminId,result.message,pending.key+':testimoni');
    }
  }
}

const contentFields=['text','photo','document','audio','video','voice','video_note','animation','sticker','contact','location','venue','poll','dice','game','paid_media','story','checklist'];
const hasContent = message => contentFields.some(field=>message[field]!=null);
