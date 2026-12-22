import assert from 'node:assert/strict';
import {Promotions} from '../src/promotions.js';
import {Transport} from '../src/transport.js';
const state=new Map(),queued=[],previews=[];
const local={authGet:key=>state.get(key),authSet:(key,value)=>state.set(key,value),queueBroadcast:(...args)=>queued.push(args)};
const api={catalog:async()=>({categories:[{id:1,name:'Produk *Contoh*'}],variants:[
  {id:'v1',category_id:1,name:'Bulanan | Private',price:16000,ready:1},
  {id:'v2',category_id:1,name:'Tahunan',price:160000,ready:1},
]})};
const promotions=new Promotions(api,local,{client:{me:{username:'example_bot'}},send:async(jid,content)=>previews.push(content)});
const draft=promotions.begin(1,'tg:1');
promotions.save({...draft,image:'file-id',description:'**Manfaat**\n\n- Akses premium\n\n<details><summary>Syarat</summary>Baca sebelum membeli.</details>'});
const ready=await promotions.preview(draft.id,'tg:1');
assert(ready.caption.includes('|:---:|:---:|'));
assert(ready.caption.includes('Rp16.000'));
assert(ready.caption.includes('Bulanan \\| Private'));
assert(previews[0].richMarkdown.includes('**Manfaat**'));
assert(previews[0].richMarkdown.includes('<details>'));
assert.equal(previews[0].image,'file-id');
await promotions.send(draft.id,'tg:1','buyers',async()=>['tg:2'],ready.previewKey);
assert.equal(queued[0][2],ready.caption);
assert.deepEqual(queued[0][4].markup,ready.markup);
const calls=[];
const transport=new Transport({},null,{});
transport.attach({call:async(method,data)=>{calls.push({method,data});return {message_id:1};}});
await transport.send('tg:1',{image:Buffer.from('sample'),richMarkdown:ready.caption,markup:ready.markup});
assert.equal(calls[0].method,'sendRichMessage');
assert(calls[0].data.rich_message.markdown.includes('<img src="tg://photo?id=banner"/>'));
assert(calls[0].data.rich_message.markdown.includes('<details>'));
assert.equal(calls[0].data.rich_message.media[0].media.media,'attach://banner');
assert.deepEqual(calls[0].data.reply_markup,ready.markup);
console.log('Rich promotions preserve all formatting, photo attachments, full rupiah prices, order buttons and queued preview content.');
