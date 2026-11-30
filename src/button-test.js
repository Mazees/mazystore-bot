import { randomBytes } from 'node:crypto';
import { generateMessageIDV2, generateWAMessageFromContent, prepareWAMessageMedia } from 'baileys';
import sharp from 'sharp';
import { renderMessage } from './ui.js';

const choices = { catalog: 'Katalog', orders: 'Pesanan saya', contact: 'Hubungi admin' };
const TTL = 30 * 60000;

export function buttonReplyId(content) {
  const native = content.interactiveResponseMessage?.nativeFlowResponseMessage;
  if (native) {
    if (typeof native.paramsJson !== 'string' || native.paramsJson.length > 4096) return '';
    try {
      const value = JSON.parse(native.paramsJson);
      let id = value?.id || value?.selectedRowId || value?.selected_row_id;
      if (!id && typeof value?.response_json === 'string' && value.response_json.length <= 4096) {
        const nested = JSON.parse(value.response_json);
        id = nested?.id || nested?.selectedRowId;
      }
      return typeof id === 'string' && id.length <= 512 ? id : '';
    }
    catch { return ''; }
  }
  if (content.listResponseMessage) {
    const id = content.listResponseMessage.singleSelectReply?.selectedRowId;
    return typeof id === 'string' && id.length <= 512 ? id : '';
  }
  const legacy = content.buttonsResponseMessage || content.templateButtonReplyMessage;
  if (legacy) {
    const id = legacy.selectedButtonId || legacy.selectedId;
    return typeof id === 'string' && id.length <= 512 ? id : '';
  }
}

export class ButtonTest {
  constructor(local, transport, adminJid) { this.local = local; this.transport = transport; this.adminJid = adminJid; }
  async handle(message) {
    const admin = message.buyer === this.adminJid && !message.selfChat;
    if (message.buttonReply !== undefined) {
      if (!admin) return true;
      const match = message.buttonReply.match(/^testbutton:([a-f0-9]{16}):(catalog|orders|contact)$/);
      const record = this.local.authGet('button-test:' + message.buyer);
      const valid = match && record && record.token === match[1] && record.jid === message.jid && Date.now() - record.created <= TTL && (!message.quotedId || message.quotedId === record.messageId);
      await this.transport.text(message.jid, renderMessage('ADMIN · UJI TOMBOL', [valid
        ? 'Klik diterima: ' + choices[match[2]] + '.\nIni hanya uji. Menu dan pesanan tidak diubah.'
        : 'Balasan tombol tidak dikenali atau uji sudah kedaluwarsa. Ketik /testbutton untuk mencoba lagi.']), message.jid + ':' + message.id + ':button-test');
      return true;
    }
    if (!admin || message.text.trim().toLowerCase() !== '/testbutton') return false;
    const socket = this.transport.socket;
    if (!socket) {
      await this.transport.text(message.jid, 'WhatsApp belum tersambung. Coba /testbutton lagi setelah koneksi pulih.', message.jid + ':' + message.id + ':button-test-offline');
      return true;
    }
    const token = randomBytes(8).toString('hex');
    const messageId = generateMessageIDV2(socket.user?.id);
    let header = { title: 'MAZY STORE · UJI MENU', hasMediaAttachment: false };
    let mediaFailed = false;
    try {
      const image = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="240"><rect width="640" height="240" fill="#172d28"/><text x="320" y="115" text-anchor="middle" font-family="sans-serif" font-size="48" font-weight="bold" fill="white">MAZY STORE</text><text x="320" y="165" text-anchor="middle" font-family="sans-serif" font-size="24" fill="#b8e4d2">UJI MENU</text></svg>')).png().toBuffer();
      const media = await prepareWAMessageMedia({ image }, { upload: socket.waUploadToServer });
      header = { hasMediaAttachment: true, imageMessage: media.imageMessage };
    } catch { mediaFailed = true; }
    const row = (id, title, description) => ({ id: 'testbutton:' + token + ':' + id, title, description });
    const select = (title, rows, icon) => ({
      name: 'single_select', buttonParamsJson: JSON.stringify({ title, sections: [{ title: 'MAZY STORE', rows }], icon }),
    });
    const card = generateWAMessageFromContent(message.jid, {
      interactiveMessage: {
        header,
        body: { text: 'Tekan Menu untuk membuka daftar seperti script referensi, lalu pilih salah satu item. Ini hanya uji; pesanan dan menu utama tidak diubah.' },
        footer: { text: 'Uji single_select · khusus admin' },
        nativeFlowMessage: {
          buttons: [
            { name: '', buttonParamsJson: '' },
            select('Menu', [row('catalog', 'Katalog', 'Uji pilihan katalog'), row('orders', 'Pesanan saya', 'Uji pilihan pesanan')], 'DEFAULT'),
            { name: '', buttonParamsJson: '' },
            select('Support', [row('contact', 'Hubungi admin', 'Uji pilihan bantuan')], 'REVIEW'),
          ],
          messageParamsJson: '{}',
        },
      },
    }, { userJid: socket.user?.id, messageId });
    this.local.authSet('button-test:' + message.buyer, { token, jid: message.jid, messageId, created: Date.now() });
    this.local.markOutgoing(messageId);
    this.local.saveMessage(messageId, card.message);
    try {
      // Metadata relay mengikuti elaina-baileys 1.4.7 pada script referensi.
      await socket.relayMessage(message.jid, card.message, { messageId, additionalNodes: [{
        tag: 'biz',
        attrs: { actual_actors: '2', host_storage: '2', privacy_mode_ts: String(Math.floor(Date.now() / 1000)) },
        content: [
          { tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] },
          { tag: 'quality_control', attrs: { decision_id: randomBytes(20).toString('hex'), source_type: 'third_party' }, content: [{ tag: 'decision_source', attrs: { value: 'df' } }] },
        ],
      }] });
      await this.transport.text(message.jid, 'Uji Menu/Support sudah direlay tanpa error. Periksa kartu di HP, buka Menu, lalu pilih item. Bot harus membalas “Klik diterima”.' + (mediaFailed ? ' Header gambar gagal disiapkan; uji memakai header teks.' : '') + ' Jika kartu tidak muncul, format referensi belum terbukti bekerja pada koneksi ini. /admin tetap memakai polling.', message.jid + ':' + message.id + ':button-test-result');
    } catch {
      await this.transport.text(message.jid, 'Relay uji tombol gagal atau hasilnya belum dapat dipastikan. Tidak ada kirim ulang otomatis dan tidak ada perubahan pesanan. Menu polling tetap tersedia melalui /admin.', message.jid + ':' + message.id + ':button-test-result');
    }
    return true;
  }
}
