import { randomUUID } from 'node:crypto';

const KEY = 'settings:social-links';
const titleText = value => String(value).replace(/[*~]/g, '').trim();
export class SocialLinks {
  constructor(local) { this.local = local; }
  list() { return this.local.authGet(KEY) || []; }
  title(value) {
    const title = titleText(value);
    if (!title || title.length > 80 || /[\r\n\u0000-\u001f\u007f]/.test(title)) throw new Error('Ketik judul satu baris, 1–80 karakter.');
    return title;
  }
  url(value) {
    let url;
    try { url = new URL(value); } catch { throw new Error('Kirim link HTTPS yang valid.'); }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || /\s/.test(value) || value.length > 512) throw new Error('Kirim link HTTPS tanpa spasi, maksimal 512 karakter.');
    return url.href.replace(/\*/g, '%2A').replace(/~/g, '%7E');
  }
  save({ id = randomUUID(), title, url, version }) {
    const links = this.list(), index = links.findIndex(link => link.id === id);
    if (version !== undefined && (index < 0 || links[index].version !== version)) throw new Error('Link sudah berubah atau dihapus. Buka kembali Pengaturan → Link Publik Toko.');
    const entry = { id, title: this.title(title), url: this.url(url), version: (version || 0) + 1 };
    if (index < 0) links.push(entry); else links[index] = entry;
    this.local.authSet(KEY, links);
    return entry;
  }
  remove(id, version) {
    const links = this.list(), entry = links.find(link => link.id === id);
    if (!entry || entry.version !== version) throw new Error('Link sudah berubah atau dihapus. Buka kembali Pengaturan → Link Publik Toko.');
    this.local.authSet(KEY, links.filter(link => link.id !== id));
  }
  footer() {
    const links = this.list();
    return links.length ? '────────────────────\n*GRUP & SOSMED*\n\n' + links.map(link => '*' + link.title + '*\n' + link.url).join('\n\n') : '';
  }
}
