import { html } from './telegram.js';
import { telegramMarkdown, telegramPlain } from './ai-markdown.js';
import { renderMessage, splitMessage } from './ui.js';

const format='mazy-delivery-v1';
export function validateDeliveryTemplate(value) {
  if(typeof value!=='string' || value.length>2000)throw new Error('Pesan Penyerahan maksimal 2000 karakter.');
  const unknown=[...value.matchAll(/\{([^{}]+)\}/g)].find(match=>!['item','produk','varian','id_pesanan'].includes(match[1]));
  if(unknown)throw new Error('Placeholder tidak dikenal: '+unknown[0]);
  if((value.match(/\{item\}/g)||[]).length>1)throw new Error('Gunakan {item} maksimal satu kali.');
}

// Persist the original item separately from formatting and freeze the message on preparation.
export function deliveryPayload(order,item,{template='',part='',footer=''}={}) {
  validateDeliveryTemplate(template);
  const header=renderMessage('MAZY STORE · BARANG',[
    `ID Pesanan: ${order.id}\nProduk: ${order.product}\nVarian: ${order.variant}${part?'\n'+part:''}`,
  ]);
  const values={produk:order.product,varian:order.variant,id_pesanan:order.id};
  const source=template.includes('{item}')?template:'{item}'+(template?'\n\n'+template:footer?'\n\n'+footer:'');
  const segments=source.split(/(\{item\})/).filter(Boolean).map(text=>text==='{item}'?{item:String(item)}:
    {text:text.replace(/\{(produk|varian|id_pesanan)\}/g,(_,key)=>values[key])});
  const filename=order.id+(part?'-'+part.match(/\d+/)?.[0]:'')+'.txt';
  return JSON.stringify({format,header,segments,filename});
}

export function deliveryMessage(payload) {
  let data;
  try {data=JSON.parse(payload);}catch { /* Deliveries prepared before this format. */ }
  if(data?.format!==format){
    const header=renderMessage('MAZY STORE · BARANG');
    const boundary=payload.startsWith(header+'\n\n')?payload.indexOf('\n\n',header.length+2):-1;
    data=boundary<0?{header,segments:[{item:payload}]}:{header:payload.slice(0,boundary),segments:[{item:payload.slice(boundary+2)}]};
  }
  const item=data.segments.filter(segment=>segment.item!==undefined).map(segment=>segment.item).join('\n\n');
  const notes=data.segments.filter(segment=>segment.text!==undefined).map(segment=>segment.text).join('').trim();
  const caption=[data.header,notes].filter(Boolean).join('\n\n────────────────────\n\n');
  const captionChunks=telegramMarkdown(caption,{template:true}).flatMap(chunk=>telegramPlain(chunk).length<=1024?[chunk]:
    splitMessage(telegramPlain(chunk),1000).map(html));
  const orderId=data.header.match(/ID Pesanan:\s*([^\n]+)/)?.[1] || 'barang';
  const filename=(data.filename || orderId+(data.header.match(/Barang (\d+)\//)?'-'+data.header.match(/Barang (\d+)\//)[1]:'')+'.txt').replace(/[^a-zA-Z0-9_.-]/g,'_');
  return {document:Buffer.from(item,'utf8'),filename,captionChunks};
}
