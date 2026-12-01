import { Telegram } from '../src/telegram.js';
const token=process.env.TELEGRAM_BOT_TOKEN;
if(!token)throw new Error('Isi TELEGRAM_BOT_TOKEN di .env terlebih dahulu.');
const username=process.env.ADMIN_TELEGRAM_USERNAME;
if(!/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username || ''))throw new Error('Isi ADMIN_TELEGRAM_USERNAME akun pribadimu di .env terlebih dahulu, tanpa @.');
const client=new Telegram(token);
try {
  await client.start();
  console.log('Kirim /start ke @'+client.me.username+'. Hentikan bot panel saat mengambil ID.');
  let found=false,offset=0;
  while(!found){
    const updates=await client.call('getUpdates',{offset,timeout:25,allowed_updates:['message']},35000);
    for(const update of updates){offset=update.update_id+1;if(update.message?.chat.type==='private' && !update.message.from.is_bot && update.message.from.username?.toLowerCase()===username.toLowerCase()){console.log('ADMIN_TELEGRAM_ID='+update.message.from.id+'\nADMIN_TELEGRAM_USERNAME='+(update.message.from.username || 'Atur username akun Telegram terlebih dahulu'));found=true;break;}}
  }
} catch {console.error('Gagal membaca ID. Periksa token dan pastikan bot panel sudah berhenti.');process.exitCode=1;}
