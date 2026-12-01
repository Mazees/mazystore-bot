const clean = value => String(value).replace(/`/g, 'ʼ').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\t/g, '  ').split('\n').map(line => line.trimEnd()).join('\n').trim();
const bold = value => `*${clean(value).replace(/\*/g, '')}*`;

export function renderMessage(title, sections = []) {
  const body = sections.filter(value => value !== undefined && value !== null).map(clean).filter(Boolean);
  const header = '┏━━━━━━━━━━━━━━━━━━━\n┃  ' + bold(clean(title).replaceAll(' · ', ' | ')) + '\n┗━━━━━━━━━━━━━━━━━━━';
  return header + (body.length ? '\n\n' + body.join('\n\n────────────────────\n\n') : '');
}

// Preserve links and protected credential blocks when splitting Telegram text.
const length = value => Array.from(value.replace(/\uE000([A-Za-z0-9+/=]*)\uE001/g,(_,encoded)=>Buffer.from(encoded,'base64').toString('utf8'))).length;
export function splitMessage(text, limit = 4000) {
  if(length(text)<=limit)return[text];
  const chunks=[];let buffer='',size=0;
  for(const token of text.match(/\uE000[A-Za-z0-9+/=]*\uE001|\*[^\n*]+\*|https?:\/\/\S+|\s+|[^\s*]+|\*/gu)||[]) {
    const count=length(token);
    if(size+count>limit && buffer){if(buffer.trim())chunks.push(buffer.trim());buffer='';size=0;}
    if(count>limit){
      if(/^https?:\/\//.test(token))throw new Error('Link melebihi batas pesan Telegram.');
      const chars=Array.from(token);while(chars.length>limit)chunks.push(chars.splice(0,limit).join(''));
      buffer=chars.join('');size=length(buffer);
    }else{buffer+=size?token:token.trimStart();size=length(buffer);}
  }
  if(buffer.trim())chunks.push(buffer.trim());return chunks;
}
