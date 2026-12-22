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
  const parts=telegramMarkdown(data.header,{template:true}).map(text=>({html:text,rich:'<p>'+text.replaceAll('\n','<br>')+'</p>'}));
  const split=(value,limit)=>{
    const chunks=[];let chunk='';
    for(const character of value){
      if(chunk.length+character.length>limit){chunks.push(chunk);chunk='';}
      chunk+=character;
    }
    if(chunk)chunks.push(chunk);
    return chunks;
  };
  for(const segment of data.segments){
    if(segment.item!==undefined){
      const itemChunks=split(segment.item,3500);
      const total=split(segment.item,1024).length;
      let number=0;
      for(const chunk of itemChunks){
        const code='<code>'+html(chunk)+'</code>';
        const buttons=split(chunk,1024).map(value=>{
          number++;
          const attribute=html(value).replaceAll('"','&quot;').replaceAll('\r','&#13;').replaceAll('\n','&#10;');
          return '<tg-button type="copy_text" text="'+attribute+'">'+(total===1?'Salin Barang':'Salin Bagian '+number)+'</tg-button>';
        });
        parts.push({html:code,rich:'<p>'+code+'</p><tg-button-row>'+buttons.join('')+'</tg-button-row>'});
      }
    }else for(const text of telegramMarkdown(segment.text,{template:true,empty:''})){
      parts.push({html:text,rich:'<p>'+text.replaceAll('\n','<br>')+'</p>'});
    }
  }
  const htmlChunks=[],richChunks=[];
  let size=0;
  for(const part of parts.filter(part=>part.html)){
    if(htmlChunks.length && size+part.html.length+2<=3800){
      htmlChunks[htmlChunks.length-1]+='\n\n'+part.html;richChunks[richChunks.length-1]+=part.rich;size+=part.html.length+2;
    }else{htmlChunks.push(part.html);richChunks.push(part.rich);size=part.html.length;}
  }
  return {text:'',htmlChunks,richChunks,html:true};
}
