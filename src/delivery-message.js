import { html } from './telegram.js';
import { telegramMarkdown } from './ai-markdown.js';
import { renderMessage } from './ui.js';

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
  return JSON.stringify({format,header,segments});
}

export function deliveryMessage(payload) {
  let data;
  try {data=JSON.parse(payload);}catch { /* Deliveries prepared before this format. */ }
  if(data?.format!==format){
    const header=renderMessage('MAZY STORE · BARANG');
    if(!payload.startsWith(header+'\n\n'))return {text:payload,plain:true};
    const boundary=payload.indexOf('\n\n',header.length+2);
    if(boundary<0)return {text:payload,plain:true};
    data={header:payload.slice(0,boundary),segments:[{item:payload.slice(boundary+2)}]};
  }
  const htmlChunks=telegramMarkdown(data.header,{template:true});
  for(const segment of data.segments){
    if(segment.item!==undefined){
      // Keep long cookies and Unicode intact; each Telegram chunk remains a monospace span.
      let chunk='';
      for(const character of segment.item){
        if(chunk.length+character.length>3500){htmlChunks.push('<code>'+html(chunk)+'</code>');chunk='';}
        chunk+=character;
      }
      if(chunk)htmlChunks.push('<code>'+html(chunk)+'</code>');
    }else htmlChunks.push(...telegramMarkdown(segment.text,{template:true,empty:''}));
  }
  // Combine short sections, retaining balanced HTML and a safe Telegram length.
  const combined=[];
  let size=0;
  for(const chunk of htmlChunks.filter(Boolean)){
    if(combined.length && size+chunk.length+2<=3800){combined[combined.length-1]+='\n\n'+chunk;size+=chunk.length+2;}
    else{combined.push(chunk);size=chunk.length;}
  }
  return {text:'',htmlChunks:combined,html:true};
}
