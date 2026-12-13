import { AdminAi } from './admin-ai.js';
import { GroupAi } from './group-ai.js';
import { registerPublicCommands, registerAdminCommands, registerSupportCommands } from './commands.js';
import pino from 'pino';
import { loadConfig } from './config.js';
import { StoreApi } from './api.js';
import { LocalStore } from './local-store.js';
import { Transport } from './transport.js';
import { StoreBot } from './bot.js';
import { createApp } from './server.js';
import { AutoPayment } from './auto-payment.js';
import { PaymentExpiry } from './payment-expiry.js';
import { AutoDelivery } from './delivery.js';
import { Telegram } from './telegram.js';
import { TelegramUpdates } from './updates.js';

const config=loadConfig(),logger=pino({level:config.logLevel});
const local=new LocalStore(config.dataDir,config.dataKey),api=new StoreApi(config),client=new Telegram(config.botToken),transport=new Transport(local,api,config);
const autoPayment=new AutoPayment(api,transport,config,details=>logger.warn(details,'AutoGoPay verification'));transport.autoPayment=autoPayment;
const status={telegram:false,database:false,stopping:false};
const expiry=new PaymentExpiry(api,autoPayment,transport,details=>logger.warn(details,'Kedaluwarsa pembayaran belum diproses'));
transport.paymentExpiry=expiry;
const runExpiry=()=>status.stopping || !status.telegram ? Promise.resolve() : expiry.tick().catch(error=>logger.warn({code:error.code,status:error.status},'Pengecekan batas pembayaran gagal'));
const reconcileExpired=()=>status.stopping || !status.telegram ? Promise.resolve() : expiry.reconcileExpired().catch(error=>logger.warn({code:error.code,status:error.status},'Rekonsiliasi pembayaran kedaluwarsa gagal'));
const bot=new StoreBot(api,transport,config,local,()=>({...status}),details=>logger.warn(details,'Permintaan admin gagal'));
const adminAi=new AdminAi({admin:bot.admin,transport,config,report:details=>logger.warn(details,'Bot AI Admin gagal menangani permintaan')});
bot.admin.ai=adminAi;
const groupAi=new GroupAi({client,local,api,socialLinks:bot.admin.socialLinks,testimonials:bot.admin.testimonials,settings:()=>adminAi.settings(),provider:adminAi.provider,dailyLimit:config.groupAiDailyLimit,report:details=>logger.warn(details,'Bot AI grup gagal menangani permintaan')});
const updates=new TelegramUpdates(client,bot,local,transport,config,details=>logger.warn(details,'Permintaan gagal'),groupAi);
const delivery=new AutoDelivery(api,transport,local,config);
const runDelivery=()=>status.stopping?Promise.resolve():delivery.tick().catch(()=>logger.warn('Pengiriman stok belum dapat diperiksa.'));
api.onDelivery=()=>{delivery.requested=true;void runDelivery();};
const port=Number(process.env.PORT || process.env.SERVER_PORT || 3000);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PORT tidak valid.');
const server=createApp(status).listen(port,process.env.HOST || '0.0.0.0',()=>logger.info({port},'Express aktif'));
server.on('error',()=>{logger.error('Express gagal memakai PORT.');void shutdown(1);});
async function probe(){try{await api.health();status.database=true;}catch{status.database=false;}}
const flush=()=>status.stopping?Promise.resolve():transport.drain().then(()=>delivery.requested?runDelivery():undefined).catch(()=>logger.warn('Antrean belum dapat diproses.'));
let flushScheduled=false;
local.onEnqueue=()=>{if(flushScheduled || status.stopping)return;flushScheduled=true;setImmediate(()=>{flushScheduled=false;void flush();});};
const timers=[setInterval(()=>{void flush();},100),setInterval(()=>{void runExpiry();},15000),setInterval(()=>{void reconcileExpired();},30000),setInterval(()=>{void runDelivery();},60000),setInterval(()=>{void probe();},300000),setInterval(()=>local.cleanup(),60000)];
let polling=false,closing=false;
async function poll() {
  polling=true;
  let offset=local.authGet('telegram:offset') || 0;
  while(!status.stopping) {
    try {
      const batch=await client.call('getUpdates',{offset,timeout:25,allowed_updates:['message','callback_query','my_chat_member']},35000);
      status.telegram=true;
      for(const update of batch){if(status.stopping)break;await updates.handle(update);offset=update.update_id+1;local.authSet('telegram:offset',offset);}
    } catch(error) {
      status.telegram=false;
      logger.warn({status:error.status || 0},'Telegram belum dapat dihubungi.');
      if([401,409].includes(error.status)){void shutdown(1);break;}
      await new Promise(resolve=>setTimeout(resolve,Math.min(error.retryAfter || 3000,60000)));
    }
  }
  polling=false;
}
async function shutdown(code=0) {
  if(closing)return;closing=true;status.stopping=true;
  for(const timer of timers)clearInterval(timer);
  server.close();
  await Promise.all([adminAi.stop(),groupAi.stop()]);
  while(polling||transport.draining||delivery.running||expiry.running||expiry.reconciling)await new Promise(resolve=>setTimeout(resolve,50));
  local.close();process.exitCode=code;
}
process.on('SIGINT',()=>void shutdown());process.on('SIGTERM',()=>void shutdown());
try {await client.start();const registrations=await Promise.allSettled([registerPublicCommands(client),registerAdminCommands(client,config.adminId),...(bot.support?[registerSupportCommands(client,bot.support.forumId,config.adminId)]:[])]);if(registrations.some(result=>result.status==='rejected'))logger.warn('Daftar command belum seluruhnya terdaftar. Admin dapat mengirim /start untuk mencoba ulang daftar khusus admin.');transport.attach(client);if(!status.stopping)adminAi.start();status.telegram=true;await probe();await runDelivery();logger.info({username:client.me.username},'Bot Telegram aktif');void runExpiry();void poll();}
catch{logger.error('Telegram gagal dimulai. Periksa token BotFather dan koneksi panel.');await shutdown(1);}
