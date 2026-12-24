import { collectImage } from './media.js';

export const identity = id => 'tg:' + String(id);
export const telegramProfile = user => ({
  id:String(user.id),
  name:[user.first_name,user.last_name].filter(Boolean).join(' '),
  username:user.username || '',
});
export const telegramId = value => {
  if (!/^tg:[1-9]\d*$/.test(String(value))) throw new Error('Tujuan Telegram tidak valid.');
  return String(value).slice(3);
};
export const html = value => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
export const literal = value => '\uE000'+Buffer.from(String(value),'utf8').toString('base64')+'\uE001';
export const telegramActionLink = text => text.match(/(?:^|\n)((?:https:\/\/t\.me\/|tg:\/\/user\?id=)[^\s]+)\s*$/)?.[1];
export const mainKeyboard = {is_persistent:true,resize_keyboard:true,keyboard:[[{text:'Katalog',style:'primary'}],[{text:'Pesanan saya',style:'primary'},{text:'Hubungi admin',style:'primary'}]]};

export class Telegram {
  constructor(token, request = fetch) { this.token=token;this.request=request;this.me=null; }
  async call(method, data = {}, timeout = 20000) {
    const binary = Object.values(data).some(Buffer.isBuffer);
    let body;
    if (binary) {
      body=new FormData();
      for(const [key,value] of Object.entries(data)) if(value!==undefined && value!==null && key!=='document_filename' && key!=='document_mime_type') body.append(key,Buffer.isBuffer(value)?new Blob([value],key==='document'?{type:data.document_mime_type || 'text/plain;charset=utf-8'}:{}):typeof value==='object'?JSON.stringify(value):String(value),...(Buffer.isBuffer(value)?[key==='document'?(data.document_filename || 'barang.txt'):'image.png']:[]));
    } else body=JSON.stringify(data);
    let response, payload;
    try { response=await this.request('https://api.telegram.org/bot'+this.token+'/'+method,{method:'POST',body,headers:binary?undefined:{'Content-Type':'application/json'},signal:AbortSignal.timeout(timeout)});payload=await response.json(); }
    catch { throw Object.assign(new Error('Koneksi Telegram gagal atau melewati batas waktu.'),{uncertain:true}); }
    if(!response.ok || !payload.ok) {
      const retryAfter=Number(payload.parameters?.retry_after || 0)*1000;
      const code=Number(payload.error_code || response.status);
      throw Object.assign(new Error(code===429?'Telegram membatasi kiriman. Tunggu sebelum mencoba kembali.':code===403?'Bot tidak dapat menghubungi pelanggan ini.':'Telegram menolak permintaan.'),{status:code,retryAfter,blocked:code===403,notSent:true,entityParseError:/can't parse entities/i.test(payload.description || ''),notModified:/message is not modified/i.test(payload.description || ''),topicNotModified:/TOPIC_NOT_MODIFIED|TOPIC_NOT_CLOSED|topic is not (?:modified|closed)/i.test(payload.description || ''),topicMissing:code===400 && /TOPIC_ID_INVALID|TOPIC_DELETED|TOPIC_NOT_FOUND|(?:message thread|topic|forum topic|top forum topic message) not found/i.test(payload.description || ''),editUnavailable:/message to edit not found|message can.t be edited/i.test(payload.description || '')});
    }
    return payload.result;
  }
  async start() {
    this.me=await this.call('getMe');
    const webhook=await this.call('getWebhookInfo');
    if(webhook.url) await this.call('deleteWebhook',{drop_pending_updates:false});
    return this.me;
  }
  async download(file, maxBytes) {
    if(Number(file.file_size || 0)>maxBytes) throw new Error('Gambar terlalu besar. Maksimal 5 MB.');
    const info=await this.call('getFile',{file_id:file.file_id});
    const response=await this.request('https://api.telegram.org/file/bot'+this.token+'/'+info.file_path,{signal:AbortSignal.timeout(30000)});
    if(!response.ok || Number(response.headers.get('content-length') || 0)>maxBytes) throw new Error('File gagal diunduh atau terlalu besar.');
    return collectImage(response.body,maxBytes);
  }
}
