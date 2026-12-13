import { JoinChannel } from './join-channel.js';
import { registerAdminCommands } from './commands.js';
import { Readable } from 'node:stream';
import { html, identity, telegramId, telegramProfile } from './telegram.js';
import { readStockFile } from './media.js';
const entries={'Katalog':'/menu','Pesanan saya':'/pesanan','Hubungi admin':'/chat','Batalkan pesanan':'/batal'};
export class TelegramUpdates {
  constructor(client,bot,local,transport,config,report=()=>{},groupAi) {Object.assign(this,{client,bot,local,transport,config,report,groupAi});this.joinChannel=new JoinChannel(client,local,transport,config);}
  async handle(update) {
    let callback=update.callback_query,message=callback?.message || update.message;
    // Acknowledgement must not hold the action behind a slow Telegram response.
    if(callback)void this.client.call('answerCallbackQuery',{callback_query_id:callback.id}).catch(()=>{});
    if(update.my_chat_member){
      const {chat,new_chat_member}=update.my_chat_member;
      if(chat.type==='supergroup'){
        const forums=new Set(this.local.authGet('support:known-forums') || []);
        if(new_chat_member.status==='administrator')forums.add(String(chat.id));
        else forums.delete(String(chat.id));
        this.local.authSet('support:known-forums',[...forums]);
      }
      return;
    }
    if(message?.chat?.type==='private' && message.chat_shared && !callback){
      if(message.from && !message.from.is_bot && identity(message.from.id)===this.config.adminId && String(message.chat.id)===String(message.from.id)){
        return this.bot.selectSupportForum(message.chat_shared);
      }
      return;
    }
    const ticketSetup=!callback && /^(?:group|supergroup)$/.test(message?.chat?.type || '') && message.text?.trim().match(/^\/aktifkantiket(?:@([A-Za-z0-9_]+))?$/i);
    if(ticketSetup && (!ticketSetup[1] || ticketSetup[1].toLowerCase()===this.client.me?.username?.toLowerCase()))return this.setupTicketForum(update);
    if(this.bot.support && String(message?.chat?.id)===this.bot.support.forumId){
      const key='telegram:ticket-forum:'+update.update_id;
      if(this.local.hasSeen(key))return;
      try {await this.bot.support.handleForum(update);}
      catch(error){
        this.report({code:error.code || 'TICKET_FORUM',status:error.status || 0});
        if(callback?.from && identity(callback.from.id)===this.config.adminId || !callback && message.from && identity(message.from.id)===this.config.adminId) {
          await this.transport.send(this.bot.support.forumId,{threadId:message.message_thread_id,text:'Permintaan di topik bantuan belum dapat dipastikan. Periksa status sebelum mencoba lagi.'}).catch(()=>{});
        }
      }
      this.local.markSeen(key);
      return;
    }
    if(!callback && ['group','supergroup'].includes(message?.chat?.type)){
      if(message.new_chat_members?.length)return this.welcomeMembers(update);
      this.groupAi?.handle(update);
      return;
    }
    const user=callback?.from || message?.from;
    if(!message || message.chat?.type!=='private' || !user || user.is_bot || String(message.chat.id)!==String(user.id))return;
    const buyer=identity(user.id),seen='telegram:update:'+update.update_id;
    if(this.local.hasSeen(seen))return;
    const allowed = await this.joinChannel.check(update,buyer);
    if (!allowed) {
      this.local.markSeen(seen); return;
    }
    update = allowed; callback = update.callback_query; message = callback?.message || update.message;
    let text=callback?'':message.text || message.caption || '';
    text=entries[text] || text.replace(/^\/(\w+)@[A-Za-z0-9_]+(?=\s|$)/,'/$1');
    const event={telegramMessageId:!callback ? message.message_id : undefined,hasDocument:!callback && Boolean(message.document),jid:buyer,buyer,id:String(update.update_id),text,profile:telegramProfile(user),buttonReply:callback?String(callback.data || ''):undefined,cardId:callback?String(message.message_id):undefined,cardKeyboard:callback?message.reply_markup?.inline_keyboard:undefined,cardKind:message.photo?'photo':'text',quotedId:!callback && message.reply_to_message?String(message.reply_to_message.message_id):undefined};
    const photo=callback?undefined:message.photo?.at(-1);
    if(photo)event.image=async()=>{if(Number(photo.file_size || 0)>this.config.maxImageBytes)throw new Error('Gambar terlalu besar. Maksimal 5 MB.');return photo.file_id;};
    if(!callback && message.document && buyer===this.config.adminId)event.document=()=>readStockFile({fileName:message.document.file_name,fileLength:message.document.file_size},async()=>Readable.from(await this.client.download(message.document,262144)));
    try {
      const supportAction=await this.bot.support?.handleBuyer(update,buyer,text);
      if(supportAction){
        if(supportAction==='catalog')await this.bot.handle({...event,text:'/menu',buttonReply:undefined});
        this.local.markSeen(seen);
        return;
      }
      if(text==='/id'){await this.transport.send(buyer,{text:'ID Telegram: '+telegramId(buyer),plain:true});}
      else {
        if(/^\/start(?:\s|$)/.test(text)){
          if(buyer===this.config.adminId)try{await registerAdminCommands(this.client,buyer);}catch(error){this.report({code:'COMMANDS_REGISTER',status:error.status || 0});}
        }
        await this.bot.handle(event);
      }
    } catch(error) {
      this.report({code:error.code || 'TELEGRAM_REQUEST',status:error.status || 0,operation:callback?'callback':text==='/menu'?'catalog':text==='/pesanan'?'order':'message',errorType:error.name,location:String(error.stack || '').split('\n').slice(1,4).map(line=>line.trim()).filter(line=>/^at /.test(line)).join(' | ')});
      await this.transport.text(buyer,error.status && error.status<500 || error.message?.startsWith('Gambar terlalu besar')?error.message:'Permintaan belum dapat dipastikan. Periksa pesanan sebelum mengulang tindakan.',seen+':error');
    }
    this.local.markSeen(seen);
  }
  async setupTicketForum({update_id,message}) {
    if(message.sender_chat || !message.from || message.from.is_bot || identity(message.from.id)!==this.config.adminId)return;
    const key='telegram:ticket-setup:'+update_id;
    if(this.local.hasSeen(key))return;
    const forumId=String(message.chat.id);
    let text='Forum bantuan aktif. Buyer sekarang bisa membuka klaim dari Pesanan saya.';
    try {await this.bot.activateTicketForum(forumId);}
    catch(error){
      text=error.code==='TICKET_SETUP' ? error.message : 'Forum belum bisa diperiksa. Pastikan bot sudah menjadi admin dengan izin Kelola Topik.';
      this.report({code:error.code || 'TICKET_SETUP',status:error.status || 0});
    }
    this.local.markSeen(key);
    await this.transport.send(forumId,{text,threadId:message.message_thread_id}).catch(error=>
      this.report({code:'TICKET_SETUP_REPLY',status:error.status || 0}));
  }
  async welcomeMembers({update_id,message}) {
    const members=message.new_chat_members.filter(member=>!member.is_bot);
    const me=this.client.me;
    if(!members.length || !me?.username)return;
    const key='telegram:group-welcome:'+update_id;
    if(this.local.hasSeen(key))return;
    const chat_id=message.chat.id;
    try {
      const member=await this.client.call('getChatMember',{chat_id,user_id:me.id},4000);
      if(!['administrator','creator'].includes(member?.status))return;
      const names=members.slice(0,5).map(member=>html(member.first_name || 'Kak')).join(', ');
      const others=members.length>5 ? ' dan '+(members.length-5)+' anggota lainnya' : '';
      this.local.markSeen(key);
      await this.client.call('sendMessage',{
        chat_id,message_thread_id:message.message_thread_id,parse_mode:'HTML',
        text:`Halo, ${names}${others}! 👋\nSelamat datang di <b>Mazy Store</b>.\n\nMau tanya soal produk, stok, atau cara order? Tag @${html(me.username)} lalu tulis pertanyaanmu.`,
        reply_markup:{inline_keyboard:[[{text:'Buka Katalog & Order',url:'https://t.me/'+me.username+'?start=order'}]]},
      },6000);
    } catch(error) {
      this.report({code:'GROUP_WELCOME',status:error.status || 0});
    }
  }
}
