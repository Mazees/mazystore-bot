import { randomBytes } from 'node:crypto';
import { Testimonials } from './testimonials.js';
import { telegramId } from './telegram.js';

export class JoinChannel {
  constructor(client, local, transport, config) { Object.assign(this, {client, local, transport, config}); this.channel = new Testimonials(local, transport); }
  async check(update, buyer) {
    if (buyer === this.config.adminId) return update;
    const callback = update.callback_query;
    const retry = callback?.data?.startsWith('join:');
    const token = retry ? callback.data.slice(5) : randomBytes(16).toString('hex');
    const key = 'channel-join:' + token;
    let pending = retry && /^[a-f0-9]{32}$/.test(token) ? this.local.authGet(key) : null;
    if (retry && (!pending || pending.buyer !== buyer || pending.messageId && pending.messageId !== String(callback.message.message_id))) {
      await this.transport.send(buyer, {text:'Tombol tidak dikenali atau bukan milikmu. Kirim command kembali.'}); return null;
    }
    if (pending?.done) { await this.transport.send(buyer, {text:'Permintaan ini sudah dijalankan. Gunakan /start untuk membuka menu.'}); return null; }
    const { targets } = this.channel.settings();
    const missing = [];
    let failed = false;
    const userId = Number(telegramId(buyer));
    for (let i=0;i<targets.length;i+=4) {
      const batch = targets.slice(i,i+4);
      const checks = await Promise.allSettled(batch.map(target =>
        this.client.call('getChatMember',{chat_id:target.id,user_id:userId})
      ));
      for (const [index,result] of checks.entries()) {
        const member = result.status==='fulfilled' ? result.value : null;
        if (['creator','administrator','member'].includes(member?.status) || member?.status==='restricted' && member.is_member===true) continue;
        if (['left','kicked'].includes(member?.status) || member?.status==='restricted' && member.is_member===false) missing.push(batch[index]);
        else failed = true;
      }
    }
    if (!missing.length && !failed) {
      if (pending) this.local.authSet(key,{...pending,done:true});
      return pending ? pending.update : update;
    }
    const buttons = missing.filter(target=>target.link).map(target=>[
      {text:'Gabung '+Array.from(target.name).slice(0,48).join(''),url:target.link,style:'primary'}
    ]);
    const instructions = [
      missing.length ? 'Gabung channel dan grup di bawah terlebih dahulu.' : '',
      missing.some(target=>!target.link) ? 'Sebagian link gabung belum tersedia. Hubungi admin.' : '',
      failed ? 'Sebagian keanggotaan belum dapat diperiksa. Silakan coba lagi sebentar.' : '',
      'Klik Coba Lagi untuk melanjutkan aktivitas.'
    ].filter(Boolean).join('\n\n');
    pending ||= {buyer,update};
    this.local.authSet(key, pending);
    const sent = await this.transport.send(buyer, {
      text:instructions,
      markup:{inline_keyboard:[...buttons,[{text:'Coba Lagi',callback_data:'join:' + token,style:'success'}]]},
      ...(retry && pending.messageId ? {edit:{id:pending.messageId,kind:'text'}} : {}),
    });
    this.local.authSet(key, {...pending,messageId:sent.id});
    return null;
  }
}
