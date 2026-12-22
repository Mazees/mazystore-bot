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
const literal = {
  name:'telegramLiteral',level:'inline',
  start(src) { const start=src.indexOf('\uE000'); return start<0 ? undefined : start; },
  tokenizer(src) {
    const match=src.match(/^\uE000([A-Za-z0-9+/=]*)\uE001/);
    if(match)return {type:'telegramLiteral',raw:match[0],text:Buffer.from(match[1],'base64').toString('utf8')};
  },
  renderer({text}) { return '<code>'+html(text)+'</code>'; },
};
const templateRenderer = Object.assign(new Renderer(),renderer,{
  em({raw,tokens}) {
    const tag=raw.startsWith('*') ? 'b' : 'i';
    return '<'+tag+'>'+this.parser.parseInline(tokens)+'</'+tag+'>';
  },
});
const markdown = new Marked({renderer,breaks:true}).use({extensions:[literal]});
const templateMarkdown = new Marked({renderer:templateRenderer,breaks:true}).use({extensions:[literal]});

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
export function telegramMarkdown(value, {template=false,empty='Tidak ada jawaban.',limit=3900} = {}) {
  const source = String(value || '').trim();
  if(!source)return [html(empty)];
  const parser = template ? templateMarkdown : markdown;
  const messages = [];
  let current = '';
  let currentLength = 0;
  const flush = () => { if(current.trim()) messages.push(current.trim()); current=''; currentLength=0; };
  for (const token of parser.lexer(source)) {
    const rendered = parser.parser([token]);
    const plain = telegramPlain(rendered);
    // Keep each message balanced, even when a single Markdown block exceeds Telegram's limit.
    if (plain.length > limit) {
      flush();
      for (const chunk of plain.match(/[\s\S]{1,700}/gu) || []) messages.push(html(chunk));
      continue;
    }
    if (currentLength + plain.length > limit) flush();
    current += rendered;
    currentLength += plain.length;
  }
  flush();
  return messages.length ? messages : (empty.match(/[\s\S]{1,700}/gu) || ['']).map(html);
}
