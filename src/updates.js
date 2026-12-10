import { JoinChannel } from './join-channel.js';
import { registerAdminCommands } from './commands.js';
import { Readable } from 'node:stream';
import { identity, telegramId } from './telegram.js';
import { readStockFile } from './media.js';
const entries={'Katalog':'/menu','Pesanan saya':'/pesanan','Hubungi admin':'/chat','Batalkan pesanan':'/batal'};
export class TelegramUpdates {
  constructor(client,bot,local,transport,config,report=()=>{},groupAi) {Object.assign(this,{client,bot,local,transport,config,report,groupAi});this.joinChannel=new JoinChannel(client,local,transport,config);}
  async handle(update) {
    let callback=update.callback_query,message=callback?.message || update.message;
    // Acknowledgement must not hold the action behind a slow Telegram response.
    if(callback)void this.client.call('answerCallbackQuery',{callback_query_id:callback.id}).catch(()=>{});
    if(!callback && ['group','supergroup'].includes(message?.chat?.type)){
      this.groupAi?.handle(update);
      return;
    }
    const user=callback?.from || message?.from;
    if(!message || message.chat?.type!=='private' || !user || user.is_bot || String(message.chat.id)!==String(user.id))return;
    const buyer=identity(user.id),seen='telegram:update:'+update.update_id;
    if(this.local.hasSeen(seen))return;
    const allowed = await this.joinChannel.check(update,buyer);
    if (!allowed) { this.local.markSeen(seen); return; }
    update = allowed; callback = update.callback_query; message = callback?.message || update.message;
    let text=callback?'':message.text || message.caption || '';
    text=entries[text] || text.replace(/^\/(\w+)@[A-Za-z0-9_]+(?=\s|$)/,'/$1');
    const event={telegramMessageId:!callback ? message.message_id : undefined,hasDocument:!callback && Boolean(message.document),jid:buyer,buyer,id:String(update.update_id),text,profile:{id:String(user.id),name:[user.first_name,user.last_name].filter(Boolean).join(' '),username:user.username || ''},buttonReply:callback?String(callback.data || ''):undefined,cardId:callback?String(message.message_id):undefined,cardKind:message.photo?'photo':'text',quotedId:!callback && message.reply_to_message?String(message.reply_to_message.message_id):undefined};
    const photo=callback?undefined:message.photo?.at(-1);
    if(photo)event.image=async()=>{if(Number(photo.file_size || 0)>this.config.maxImageBytes)throw new Error('Gambar terlalu besar. Maksimal 5 MB.');return photo.file_id;};
    if(!callback && message.document && buyer===this.config.adminId)event.document=()=>readStockFile({fileName:message.document.file_name,fileLength:message.document.file_size},async()=>Readable.from(await this.client.download(message.document,262144)));
    try {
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
}
