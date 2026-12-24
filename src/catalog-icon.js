import sharp from 'sharp';

export function normalizeCatalogIcon(value) {
  let icon=String(value || '').trim();
  if(icon.startsWith('https://')){
    let url;
    try{url=new URL(icon);}catch{throw new Error('Link ikon tidak valid.');}
    if(url.origin!=='https://dashboardicons.com' || url.search || url.hash)throw new Error('Gunakan link ikon dari dashboardicons.com.');
    const external=url.pathname.match(/^\/icons\/external\/lobehub\/([a-z0-9][a-z0-9-]{0,79})\/?$/i);
    const main=url.pathname.match(/^\/icons\/([a-z0-9][a-z0-9-]{0,79})\/?$/i);
    if(external)icon='lobehub:'+external[1];
    else if(main)icon=main[1];
    else throw new Error('Link ikon ini belum didukung. Gunakan koleksi utama atau LobeHub.');
  }
  icon=icon.toLowerCase();
  if(!/^(?:lobehub:)?[a-z0-9][a-z0-9-]{0,79}$/.test(icon))throw new Error('Gunakan nama ikon atau link Dashboard Icons. Contoh google-gemini atau lobehub:muse.');
  return icon;
}

export async function catalogIcon(value) {
  const slug=normalizeCatalogIcon(value);
  const url = slug.startsWith('lobehub:')
    ? `https://cdn.jsdelivr.net/npm/@lobehub/icons-static-png@latest/light/${slug.slice(8)}.png`
    : `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/${slug}.png`;
  const response = await fetch(url,{signal:AbortSignal.timeout(8000)});
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) throw new Error('Ikon tidak ditemukan atau layanan gambar sedang bermasalah.');
  const chunks=[];
  let length=0;
  for await (const chunk of response.body) {
    length+=chunk.length;
    if(length>4194304){throw new Error('Ukuran ikon terlalu besar.');}
    chunks.push(chunk);
  }
  const png=Buffer.concat(chunks);
  if(png.length<24 || png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' || png.readUInt32BE(16)>4096 || png.readUInt32BE(20)>4096)throw new Error('Format ikon tidak valid.');
  return sharp(png,{limitInputPixels:16777216}).resize(448,448,{fit:'contain',background:'#ffffff'}).flatten({background:'#ffffff'}).extend({top:208,bottom:208,left:544,right:544,background:'#ffffff'}).png().toBuffer();
}

