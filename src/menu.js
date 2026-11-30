import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { generateMessageIDV2, generateWAMessageFromContent, prepareWAMessageMedia, jidNormalizedUser } from 'baileys';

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

const plain = value => String(value || '').replace(/[*_~\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
const take = (value, size) => Array.from(value).slice(0, size).join('');
const mutates = option => ['confirmDelete','cancelBroadcast','retry','toggleTestimonial'].includes(option.type) || option.type === 'variantAction' && option.id !== 'delete' || option.type === 'orderAction' && !['contact','post'].includes(option.id) || ['approve','reject_proof','complete','refund','refund_complete','cancel','clear_cancel'].includes(option.id) || ['/done','/batal','/setujui'].includes(option.command);

export class InteractiveMenu {
  constructor(local, transport) { this.local = local; this.transport = transport; this.banner = null; this.uploading = null; }
  async header(socket) {
    if (this.banner?.socket === socket && Date.now() - this.banner.at < 15 * 60000) return this.banner.header;
    if (this.uploading?.socket === socket) return this.uploading.promise;
    const pending = { socket };
    pending.promise = (async () => {
      const image = await readFile(new URL('../assets/menu-banner.png', import.meta.url));
      const media = await prepareWAMessageMedia({ image }, { upload: socket.waUploadToServer });
      const header = { hasMediaAttachment: true, imageMessage: media.imageMessage };
      this.banner = { socket, at: Date.now(), header };
      return header;
    })();
    this.uploading = pending;
    try { return await pending.promise; }
    finally { if (this.uploading === pending) this.uploading = null; }
  }
  async create(jid, menu, image = null) {
    const socket = this.transport.socket;
    if (!socket) throw new Error('WhatsApp belum tersambung.');
    if (!menu.options?.length) return this.transport.send(jid, { text: menu.question });
    const header = image
      ? {hasMediaAttachment:true,...await prepareWAMessageMedia({image},{upload:socket.waUploadToServer})}
      : await this.header(socket);
    const token = randomBytes(16).toString('hex');
    const id = generateMessageIDV2(socket.user?.id);
    const groups = new Map();
    menu.options.forEach((option, index) => {
      const title = option.button || 'Menu';
      if (!groups.has(title)) groups.set(title, []);
      const [first, ...details] = option.label.split('\n');
      const full = plain(first);
      const description = plain((Array.from(full).length > 24 ? full + ' · ' : '') + details.join(' · '));
      groups.get(title).push({ id: 'menu:' + token + ':' + index, title: take(full, 24), ...(description ? { description: take(description, 72) } : {}) });
    });
    const buttons = [];
    for (const [title, rows] of groups) {
      const sections = [];
      for (let start = 0; start < rows.length; start += 10) sections.push({ title: start ? 'Pilihan lanjutan ' + (start / 10 + 1) : 'Pilihan', rows: rows.slice(start, start + 10) });
      buttons.push({ name: '', buttonParamsJson: '' }, { name: 'single_select', buttonParamsJson: JSON.stringify({ title, sections, icon: 'DEFAULT' }) });
    }
    const descriptions = new Map();
    menu.options.forEach(option => {
      const group = option.button || (menu.route === 'order' || menu.view?.screen === 'order' ? 'MENU TINDAKAN' : 'PILIHAN MENU');
      if (!descriptions.has(group)) descriptions.set(group, []);
      descriptions.get(group).push(option);
    });
    const description = [...descriptions].map(([group, options]) => {
      const rows = options.map((option, index) => {
        const [title, ...details] = option.label.split('\n');
        const heading = '*' + title.replace(/[*`\x00-\x1f]/g, '').trim() + '*';
        return details.length
          ? ['┌  ' + heading, ...details.map((line, i) => (i === details.length - 1 ? '└  ' : '│  ') + line)].join('\n')
          : (index === options.length - 1 ? '└  ' : '├  ') + heading;
      }).join('\n\n');
      if (options.length === 1 && plain(options[0].label).toLowerCase() === plain(group).toLowerCase()) return rows;
      return '*' + group.toUpperCase() + '*\n────────────────────\n' + rows;
    }).join('\n\n');
    const message = generateWAMessageFromContent(jid, {
      interactiveMessage: { header, body: { text: menu.question + '\n\n────────────────────\n\n' + description }, footer: { text: groups.size > 1 ? 'Pilih tombol di bawah' : 'Pilih melalui tombol ' + groups.keys().next().value }, nativeFlowMessage: {
        buttons, messageParamsJson: '{}',
      } },
    }, { userJid: socket.user?.id, messageId: id });
    const { question, ...reference } = menu;
    this.local.authSet('menu:' + token, { owner: menu.buyer, key: { remoteJid: jid, fromMe: true, id }, menu: reference, done: [] });
    this.local.markOutgoing(id);
    this.local.saveMessage(id, message.message);
    // Format dan metadata yang telah diuji dari script elaina-baileys 1.4.7.
    await socket.relayMessage(jid, message.message, { messageId: id, additionalNodes: [{ tag: 'biz', attrs: {
      actual_actors: '2', host_storage: '2', privacy_mode_ts: String(Math.floor(Date.now() / 1000)),
    }, content: [
      { tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }] },
      { tag: 'quality_control', attrs: { decision_id: randomBytes(20).toString('hex'), source_type: 'third_party' }, content: [{ tag: 'decision_source', attrs: { value: 'df' } }] },
    ] }] });
    return {...message, menuToken:token};
  }
  updateOrder(message, order) {
    if (!message.menuToken) return;
    const key = 'menu:' + message.menuToken, record = this.local.authGet(key);
    if (record?.menu.orderId === order.id) this.local.authSet(key, {...record,menu:{...record.menu,status:order.status,version:order.version}});
  }
  async choose(message, onChoose) {
    const match = message.buttonReply?.match(/^menu:([a-f0-9]{32}):(0|[1-9]\d*)$/);
    const record = match && this.local.authGet('menu:' + match[1]);
    const index = match ? Number(match[2]) : -1;
    const option = record?.menu.options?.[index];
    const valid = record && record.owner === message.buyer && (jidNormalizedUser(record.key.remoteJid) === jidNormalizedUser(message.jid) || jidNormalizedUser(record.key.remoteJid) === message.buyer || jidNormalizedUser(message.jid) === record.owner) && (!message.quotedId || message.quotedId === record.key.id) && option;
    if (!valid) return this.transport.text(message.jid, 'Pilihan menu tidak dikenali atau bukan milikmu. Buka /admin atau /menu untuk melanjutkan. Tidak ada perubahan pesanan.', message.jid + ':' + message.id + ':menu-missing');
    if (!this.transport.socket) throw new Error('WhatsApp belum tersambung.');
    // Pastikan banner balasan siap sebelum tindakan order mengubah data.
    await this.header(this.transport.socket);
    const repeated = record.done.includes(index);
    await onChoose(record, index, { ...message, actionKey: 'menu:' + match[1] + ':' + index, repeated });
    if (mutates(option) && !repeated) this.local.authSet('menu:' + match[1], { ...record, done: [...record.done, index] });
  }
}
