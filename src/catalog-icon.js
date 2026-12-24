import sharp from 'sharp';

export async function catalogIcon(slug) {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug || '')) throw new Error('Gunakan nama ikon Dashboard Icons, contoh google-gemini.');
  const url = new URL('https://wsrv.nl/');
  url.search = new URLSearchParams({url:`https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/${slug}.png`,w:'112',h:'112',output:'png'}).toString();
  const response = await fetch(url,{signal:AbortSignal.timeout(8000)});
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) throw new Error('Ikon tidak ditemukan atau layanan gambar sedang bermasalah.');
  const chunks=[];
  let length=0;
  for await (const chunk of response.body) {
    length+=chunk.length;
    if(length>262144){throw new Error('Ukuran ikon terlalu besar.');}
    chunks.push(chunk);
  }
  const png=Buffer.concat(chunks);
  if(png.length<24 || png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' || png.readUInt32BE(16)>112 || png.readUInt32BE(20)>112)throw new Error('Format ikon tidak valid.');
  return sharp(png,{limitInputPixels:12544}).resize(112,112,{fit:'contain',background:'#ffffff'}).flatten({background:'#ffffff'}).extend({top:52,bottom:52,left:136,right:136,background:'#ffffff'}).png().toBuffer();
}

