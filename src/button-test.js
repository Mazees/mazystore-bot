import { randomBytes } from 'node:crypto';
import { generateMessageIDV2, generateWAMessageFromContent } from 'baileys';
import { renderMessage } from './ui.js';

const choices = { catalog: 'Katalog', orders: 'Pesanan saya', contact: 'Hubungi admin' };
const TTL = 30 * 60000;

export function buttonReplyId(content) {
  const native = content.interactiveResponseMessage?.nativeFlowResponseMessage;
  if (native) {
    if (typeof native.paramsJson !== 'string' || native.paramsJson.length > 4096) return '';
    try { const value = JSON.parse(native.paramsJson); return typeof value?.id === 'string' && value.id.length <= 512 ? value.id : ''; }
    catch { return ''; }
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
    const card = generateWAMessageFromContent(message.jid, {
      messageContextInfo: { deviceListMetadata: {}, deviceListMetadataVersion: 2 },
      interactiveMessage: {
        header: { title: 'MAZY STORE · UJI TOMBOL', hasMediaAttachment: false },
        body: { text: 'Coba tekan salah satu tombol di bawah. Bot akan membalas nama tombol yang dipilih. Tidak ada perubahan pesanan.' },
        footer: { text: 'Eksperimen quick_reply · khusus admin' },
        nativeFlowMessage: { messageVersion: 1, buttons: Object.entries(choices).map(([id, label]) => ({
          name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: label, id: 'testbutton:' + token + ':' + id }),
        })) },
      },
    }, { userJid: socket.user?.id, messageId });
    this.local.authSet('button-test:' + message.buyer, { token, jid: message.jid, messageId, created: Date.now() });
    this.local.markOutgoing(messageId);
    this.local.saveMessage(messageId, card.message);
    try {
      await socket.relayMessage(message.jid, card.message, { messageId, additionalNodes: [
        { tag: 'biz', attrs: {}, content: [{ tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] }] },
        { tag: 'bot', attrs: { biz_bot: '1' } },
      ] });
      await this.transport.text(message.jid, 'Uji quick_reply sudah direlay tanpa error. Periksa kartu di HP. Jika tombol tampil, klik salah satunya; bot harus membalas “Klik diterima”. Jika kartu tidak muncul, format ini belum terbukti bekerja. Menu polling tetap tersedia melalui /admin.', message.jid + ':' + message.id + ':button-test-result');
    } catch {
      await this.transport.text(message.jid, 'Relay uji tombol gagal atau hasilnya belum dapat dipastikan. Tidak ada kirim ulang otomatis dan tidak ada perubahan pesanan. Menu polling tetap tersedia melalui /admin.', message.jid + ':' + message.id + ':button-test-result');
    }
    return true;
  }
}
