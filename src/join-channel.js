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
    let settings = this.channel.settings(), joined = !settings.channelId, notice = '';
    if (settings.channelId) {
      try {
        const member = await this.client.call('getChatMember', {chat_id:settings.channelId,user_id:Number(telegramId(buyer))});
        if (!['creator','administrator','member','restricted','left','kicked'].includes(member.status)) throw new Error('Status anggota tidak diketahui.');
        joined = ['creator','administrator','member'].includes(member.status) || member.status === 'restricted' && member.is_member === true;
      } catch { notice = 'Keanggotaan belum dapat diperiksa. Silakan coba lagi sebentar.'; }
    }
    if (joined) {
      if (pending) this.local.authSet(key, {...pending,done:true});
      return pending ? pending.update : update;
    }
    if (!settings.link) {
      try { settings = await this.channel.setChannel(settings.channelId); }
      catch { notice = 'Link channel belum dapat diakses. Hubungi admin atau coba lagi sebentar.'; }
    }
    pending ||= {buyer,update};
    this.local.authSet(key, pending);
    const sent = await this.transport.send(buyer, {
      text:'Join Channel Dibawah Terlebih Dahulu\n\n' + (notice || 'Setelah bergabung, klik Coba Lagi untuk melanjutkan command sebelumnya.'),
      markup:{inline_keyboard:[...(settings.link ? [[{text:'Join Channel',url:settings.link,style:'primary'}]] : []),[{text:'Coba Lagi',callback_data:'join:' + token,style:'success'}]]},
      ...(retry && pending.messageId ? {edit:{id:pending.messageId,kind:'text'}} : {}),
    });
    this.local.authSet(key, {...pending,messageId:sent.id});
    return null;
  }
}
