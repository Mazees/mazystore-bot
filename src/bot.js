import { randomInt } from 'node:crypto';
import { mainKeyboard, telegramId } from './telegram.js';
import { AdminNavigation } from './admin/navigation.js';
import { BuyerNavigation } from './buyer.js';
import { registerSupportCommands } from './commands.js';
import { isPrivateTicketForum, SupportTickets, ticketForumFromLink, verifyTicketForum } from './tickets.js';
export { labels } from './buyer.js';
export class StoreBot {
  constructor(api,transport,config,local,runtime=()=>({telegram:Boolean(transport.client)}),reportError=()=>{}) {
    this.api=api;this.transport=transport;this.config=config;this.local=local;
    this.admin=new AdminNavigation(api,transport,local,runtime,config,reportError);
    this.admin.configureSupportForum=link=>this.configureSupportForum(link);
    this.useTicketForum(config.ticketForumId || local.authGet('ticket:forum-id'));
    this.buyer=new BuyerNavigation(api,transport,config,local);
  }
  useTicketForum(ticketForumId) {
    this.support=ticketForumId ? new SupportTickets(this.api,this.transport,this.local,{...this.config,ticketForumId},this.admin.testimonials) : null;
    this.transport.support=this.support;
  }
  async activateTicketForum(forumId) {
    if(this.support && this.support.forumId!==forumId)throw Object.assign(new Error('Forum bantuan sudah aktif di grup lain.'),{code:'TICKET_SETUP'});
    await verifyTicketForum(this.transport.client,forumId);
    await registerSupportCommands(this.transport.client,forumId,this.config.adminId);
    this.local.authSet('ticket:forum-id',forumId);
    if(!this.support)this.useTicketForum(forumId);
  }
  async configureSupportForum(link) {
    const invite=ticketForumFromLink(link);
    if(!invite)throw Object.assign(new Error('Tempel link undangan grup privat, misalnya https://t.me/+…'),{code:'TICKET_SETUP'});
    const client=this.transport.client;
    const known=new Set(this.local.authGet('support:known-forums') || []);
    if(this.support)known.add(this.support.forumId);
    const chats=await Promise.allSettled([...known].map(chat_id=>client.call('getChat',{chat_id},4000)));
    const match=chats.find(result=>result.status==='fulfilled' && isPrivateTicketForum(result.value) &&
      ticketForumFromLink(result.value.invite_link || '')===invite);
    if(match){
      await this.activateTicketForum(String(match.value.id));
      return true;
    }
    const requestId=randomInt(1,2**31);
    await client.call('sendMessage',{
      chat_id:telegramId(this.config.adminId),
      text:'Telegram belum memberikan ID dari link ini. Tekan Pilih Grup Bantuan, lalu pilih grup yang link undangannya baru kamu kirim.',
      reply_markup:{resize_keyboard:true,one_time_keyboard:true,keyboard:[[{text:'Pilih Grup Bantuan',
        request_chat:{request_id:requestId,chat_is_channel:false,chat_is_forum:true,chat_has_username:false,bot_is_member:true},
      }]]},
    });
    this.local.authSet('support:forum-selection',{requestId,expiresAt:Date.now()+10*60_000});
    return false;
  }
  async selectSupportForum(shared) {
    const pending=this.local.authGet('support:forum-selection');
    if(!pending || shared.request_id!==pending.requestId || pending.expiresAt<=Date.now())return;
    const chatId=String(shared.chat_id);
    if(!/^-100[1-9]\d*$/.test(chatId))return;
    this.local.authSet('support:forum-selection',null);
    let text='Forum bantuan aktif. Buyer bisa membuka klaim dari Pesanan saya.';
    try { await this.activateTicketForum(chatId); }
    catch(error) { text=error.code==='TICKET_SETUP'?error.message:'Forum belum bisa diperiksa. Pastikan bot adalah admin dengan izin Kelola Topik, lalu atur kembali dari Chat & Klaim.'; }
    await this.transport.client.call('sendMessage',{chat_id:telegramId(this.config.adminId),text,reply_markup:mainKeyboard});
  }
  async menuChoice(record,index,message) {
    const m=record.menu;
    if(m.route==='admin'||m.route==='order') {
      if(record.owner!==this.config.adminId)return;
      const owner=await this.api.customer(record.owner);
      owner.session.mode='admin';
      if(message.refreshMenu)return this.admin.show({owner,message,state:m.view,save:async state=>{await this.api.session(owner.buyer,{...owner.session,admin:state});},send:(jid,text,context)=>this.transport.text(jid,text,message.id,context)},m.view || {screen:'order',orderId:m.orderId});
      if(m.route==='order')return this.admin.orderMenu(message,owner,m,index);
      return this.admin.handle({...message,menuOption:m.options[index],menuView:m.view,menuToken:m.token,refreshOnly:message.repeated},owner);
    }
    const option=m.options[index];
    if(m.route==='giveaway' && !option?.command) {
      if(message.refreshMenu || option?.type==='history')return this.buyer.giveaway.history(message);
      if(option?.type==='claim')return this.buyer.giveaway.open(message,option.id,true);
      if(option?.type==='order')return this.buyer.giveaway.detail(message,option.id);
    }
    if(message.refreshMenu)return this.buyer.handle({...message,text:'',refreshMenu:true,menuView:m.view});
    if(m.route==='giveaway' && option?.command)return this.buyer.handle({...message,text:option.command,buttonAction:true,boundOrderId:m.orderId});
    if(m.route==='command')return this.buyer.handle({...message,text:message.repeated?'/pesanan':option.command,buttonAction:true,menuView:m.view,boundOrderId:m.orderId,boundVersion:m.version});
    if(m.route==='buyer')return this.buyer.handle({...message,text:'',menuOption:option,menuView:m.view});
  }
  async handle(message) {
    if(message.buttonReply!==undefined)return this.transport.menus.choose(message,(record,index,click)=>this.menuChoice(record,index,click));
    const command=message.text.trim().split(/\s+/)[0].toLowerCase();
    if(message.buyer!==this.config.adminId)return command==='/admin'?this.transport.text(message.jid,'Menu ini hanya untuk admin.',message.id+':forbidden'):this.buyer.handle(message);
    const owner=await this.api.customer(message.buyer);
    if(command==='/admin') {
      if(message.buyer!==this.config.adminId)return this.transport.text(message.jid,'Menu ini hanya untuk admin.',message.id+':forbidden');
      owner.session.mode='admin';return this.admin.handle(message,owner);
    }
    if(message.quotedId && this.local.authGet('proof-request:'+message.jid+':'+message.quotedId))return this.buyer.handle({...message,customer:owner});
    const buyerEntry=['/start','/menu','/pesanan','/chat','/sudahbayar','/tiket','/klaim','/lapor','/akhirichat'].includes(command);
    if(message.buyer===this.config.adminId && !buyerEntry && (owner.session.mode==='admin'||message.quotedId))return this.admin.handle(message,owner);
    return this.buyer.handle({...message,customer:owner});
  }
}
