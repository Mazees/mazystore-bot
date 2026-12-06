import { Marked, Renderer } from 'marked';
import { html } from './telegram.js';

const renderer = new Renderer();
const paragraph = function ({tokens}) { return this.parser.parseInline(tokens) + '\n\n'; };
renderer.paragraph = paragraph;
renderer.heading = function ({tokens}) { return '<b>' + this.parser.parseInline(tokens) + '</b>\n\n'; };
renderer.blockquote = function ({tokens}) {
  return '<blockquote>' + this.parser.parse(tokens).trim().replace(/<\/?blockquote>/g, '') + '</blockquote>\n\n';
};
renderer.strong = function ({tokens}) { return '<b>' + this.parser.parseInline(tokens) + '</b>'; };
renderer.em = function ({tokens}) { return '<i>' + this.parser.parseInline(tokens) + '</i>'; };
renderer.del = function ({tokens}) { return '<s>' + this.parser.parseInline(tokens) + '</s>'; };
renderer.codespan = ({text}) => '<code>' + html(text) + '</code>';
renderer.code = ({text}) => '<pre>' + html(text) + '</pre>\n\n';
renderer.html = ({text}) => html(text);
renderer.hr = () => '────────────────────\n\n';
renderer.br = () => '\n';
renderer.image = ({text}) => html(text || 'Gambar');
renderer.link = function ({href,tokens}) {
  const title = this.parser.parseInline(tokens);
  try {
    const url = new URL(href);
    if (['https:', 'http:', 'tg:', 'mailto:'].includes(url.protocol)) {
      return '<a href="' + html(url.href).replaceAll('"', '&quot;') + '">' + title + '</a>';
    }
  } catch { /* Show the label as text. */ }
  return title;
};
renderer.list = function ({items,ordered,start}) {
  return items.map((item,index) => (ordered ? (Number(start)+index)+'. ' : '• ') +
    this.parser.parse(item.tokens).trim()).join('\n') + '\n\n';
};
renderer.table = function ({header,rows}) {
  return [header,...rows].map(row => row.map(cell=>this.parser.parseInline(cell.tokens)).join(' | ')).join('\n') + '\n\n';
};
const markdown = new Marked({renderer});

export const aiProcessingLabel = 'Sedang memproses permintaan…';
export const aiReadToolLabels = {
  lihat_katalog:'Sedang membaca katalog…',
  cek_stok:'Sedang memeriksa stok…',
  lihat_channel_grup:'Sedang memeriksa Channel & Grup…',
  lihat_link_toko:'Sedang membaca link toko…',
  status_bot:'Sedang mengecek sistem toko…',
};

export function telegramAiProgress(label = aiProcessingLabel, text = '') {
  const detail = text ? '\n\n'+telegramMarkdown([...text].slice(0,500).join(''))[0].replace(/<\/?(?:blockquote|pre)>/g,'') : '';
  return '<blockquote><i>'+html(label)+'</i>'+detail+'</blockquote>';
}

export function telegramPlain(value) {
  return value.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_, entity) =>
    ({amp:'&',lt:'<',gt:'>',quot:'"', '#39':"'"})[entity]);
}
export function telegramMarkdown(value) {
  const source = String(value || '').trim() || 'Tidak ada jawaban.';
  const messages = [];
  let current = '';
  const flush = () => { if(current.trim()) messages.push(current.trim()); current=''; };
  for (const token of markdown.lexer(source)) {
    const rendered = markdown.parser([token]);
    // Keep each message balanced, even when a single Markdown block exceeds Telegram's limit.
    if (rendered.length > 3900) {
      flush();
      for (const chunk of telegramPlain(rendered).match(/[\s\S]{1,700}/gu) || []) messages.push(html(chunk));
      continue;
    }
    if (current.length + rendered.length > 3900) flush();
    current += rendered;
  }
  flush();
  return messages.length ? messages : ['Tidak ada jawaban.'];
}
