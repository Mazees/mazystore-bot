import { AdminNavigation } from './admin/navigation.js';
import { BuyerNavigation } from './buyer.js';
import { SupportTickets, verifyTicketForum } from './tickets.js';
export { labels } from './buyer.js';
export class StoreBot {
  constructor(api,transport,config,local,runtime=()=>({telegram:Boolean(transport.client)}),reportError=()=>{}) {
    this.api=api;this.transport=transport;this.config=config;this.local=local;
    this.admin=new AdminNavigation(api,transport,local,runtime,config,reportError);
    this.admin.activateTicketForum=forumId=>this.activateTicketForum(forumId);
    this.useTicketForum(config.ticketForumId || local.authGet('ticket:forum-id'));
    this.buyer=new BuyerNavigation(api,transport,config,local);
  }
  useTicketForum(ticketForumId) {
    this.support=ticketForumId ? new SupportTickets(this.api,this.transport,this.local,{...this.config,ticketForumId},this.admin.testimonials) : null;
    this.transport.support=this.support;
  }
  async activateTicketForum(forumId) {
    if(this.support && this.support.forumId!==forumId)throw Object.assign(new Error('Forum lain sudah dipakai untuk tiket.'),{code:'TICKET_SETUP'});
    await verifyTicketForum(this.transport.client,forumId);
    this.local.authSet('ticket:forum-id',forumId);
    if(!this.support)this.useTicketForum(forumId);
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
    const buyerEntry=['/start','/menu','/pesanan','/chat','/sudahbayar','/tiket','/klaim','/lapor'].includes(command);
    if(message.buyer===this.config.adminId && !buyerEntry && (owner.session.mode==='admin'||message.quotedId))return this.admin.handle(message,owner);
    return this.buyer.handle({...message,customer:owner});
  }
}
