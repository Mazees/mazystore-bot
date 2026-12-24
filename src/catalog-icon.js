import sharp from 'sharp';

const iconName=/^[a-z0-9][a-z0-9._-]{0,119}$/i;
const assetHosts=new Set(['dashboardicons.com','cdn.dashboardicons.com','cdn.jsdelivr.net','raw.githubusercontent.com','unpkg.com','api.iconify.design','api.simplesvg.com','api.unisvg.com','cdn.simpleicons.org','cdn.worldvectorlogo.com','svgl.app']);
const error=()=>new Error('Gunakan nama ikon atau link halaman ikon dari dashboardicons.com.');
export function normalizeCatalogIcon(value) {
  const icon=String(value || '').trim();
  if(iconName.test(icon))return icon.toLowerCase();
  const short=icon.match(/^([a-z0-9-]+):([a-z0-9][a-z0-9._-]{0,119})$/i);
  if(short)return 'https://dashboardicons.com/icons/external/'+short[1].toLowerCase()+'/'+short[2];
  let url;
  try{url=new URL(icon);}catch{throw error();}
  if(url.origin!=='https://dashboardicons.com' || url.username || url.password)throw error();
  const parts=url.pathname.replace(/\/$/,'').split('/').slice(1);
  if(!(parts.length===2 && parts[0]==='icons' && iconName.test(parts[1]) || parts.length===4 && parts[0]==='icons' && parts[1]==='external' && parts.slice(2).every(v=>iconName.test(v))))throw error();
  return url.origin+url.pathname.replace(/\/$/,'');
}
async function bytes(response,maxBytes) {
  if(Number(response.headers.get('content-length') || 0)>maxBytes)throw new Error('Ukuran ikon terlalu besar.');
  const chunks=[];
  let length=0;
  for await(const chunk of response.body){length+=chunk.length;if(length>maxBytes)throw new Error('Ukuran ikon terlalu besar.');chunks.push(chunk);}
  return Buffer.concat(chunks);
}
function assetUrl(value) {
  const url=new URL(value,'https://dashboardicons.com');
  if(url.protocol!=='https:' || url.port && url.port!=='443' || url.username || url.password || !assetHosts.has(url.hostname))throw new Error('Sumber gambar ikon belum didukung.');
  return url;
}
async function assetResponse(value,signal) {
  let url=assetUrl(value);
  for(let redirects=0;redirects<4;redirects++){
    const response=await fetch(url,{signal,redirect:'manual'});
    if([301,302,303,307,308].includes(response.status)){
      url=assetUrl(new URL(response.headers.get('location'),url).href);
      continue;
    }
    return response;
  }
  throw new Error('Terlalu banyak pengalihan sumber ikon.');
}
async function resolveIcon(icon,signal) {
  if(!icon.startsWith('https://'))return `https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/png/${icon}.png`;
  const response=await fetch(icon,{signal,redirect:'error'});
  if(!response.ok)throw new Error('Halaman ikon tidak ditemukan atau sedang bermasalah.');
  const page=(await bytes(response,4194304)).toString('utf8');
  const images=[...page.matchAll(/<img\b[^>]*>/gi)].map(([tag])=>({
    alt:tag.match(/\balt="([^"]*)"/i)?.[1] || '',
    src:tag.match(/\bsrc="([^"]*)"/i)?.[1]?.replaceAll('&amp;','&'),
  })).filter(image=>image.src && /logo|icon/i.test(image.alt) && !/dark backgrounds|light variant/i.test(image.alt));
  const image=images.find(image=>/\(PNG\)/i.test(image.alt)) || images.find(image=>/\(WebP\)/i.test(image.alt)) || images[0];
  if(!image)throw new Error('Gambar pada halaman ikon belum dapat dibaca.');
  return assetUrl(image.src).href;
}
export async function catalogIcon(value) {
  const icon=normalizeCatalogIcon(value),signal=AbortSignal.timeout(12000);
  const url=await resolveIcon(icon,signal);
  const response=await assetResponse(url,signal);
  if(!response.ok || !/^image\/(?:png|webp|svg\+xml|jpeg)(?:;|$)/i.test(response.headers.get('content-type') || ''))throw new Error('Ikon tidak ditemukan atau layanan gambar sedang bermasalah.');
  const image=await bytes(response,4194304);
  return sharp(image,{limitInputPixels:16777216}).resize(448,448,{fit:'contain',background:'#ffffff'}).flatten({background:'#ffffff'}).extend({top:208,bottom:208,left:544,right:544,background:'#ffffff'}).png().toBuffer();
}
