import { collectImage } from '../media.js';

const clean = value => String(value || '').replace(/<[^>]+>/g,'').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim().slice(0,320);
const languageCode=language=>language==='en'?'en':'id';
const encyclopedia=language=>'https://'+languageCode(language)+'.wikipedia.org';

async function getJson(url,signal,request) {
  try {
    const response=await request(url,{
      redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(8000)]),
      headers:{Accept:'application/json','User-Agent':'MazyStoreBot/1.0 (+https://github.com/Mazees/mazystore-bot)'},
    });
    if(!response.ok || !response.body){
      await response.body?.cancel();
      throw new Error('HTTP error');
    }
    return JSON.parse((await collectImage(response.body,256*1024)).toString('utf8'));
  } catch(error) {
    if(signal.aborted)throw error;
    throw new Error('Pencarian referensi Wikipedia belum dapat dihubungi.');
  }
}

export async function searchWeb({query,language},signal,request=fetch) {
  const value=String(query || '').trim();
  if(!value || value.length>250)throw new Error('Kata kunci pencarian harus 1–250 karakter.');
  const base=encyclopedia(language);
  const url=new URL('/w/rest.php/v1/search/page',base);
  url.search=new URLSearchParams({q:value,limit:'6'});
  const {pages}=await getJson(url,signal,request);
  if(!Array.isArray(pages))throw new Error('Pencarian ensiklopedia sedang tidak tersedia.');
  return {source:'Wikipedia',results:pages.map(({title,key,description,excerpt})=>({
    title:clean(title),url:base+'/wiki/'+encodeURIComponent(key),summary:clean(description || excerpt),
  }))};
}

export async function searchReferences({article,language},signal,request=fetch) {
  const title=String(article || '').trim();
  if(!title || title.length>250)throw new Error('Isi judul artikel dari hasil pencarian.');
  const base=encyclopedia(language);
  const url=new URL('/w/api.php',base);
  url.search=new URLSearchParams({action:'query',prop:'extlinks',ellimit:'80',format:'json',formatversion:'2',titles:title});
  const response=await getJson(url,signal,request);
  const seen=new Set();
  const urls=[];
  for(const entry of response.query?.pages?.[0]?.extlinks || []){
    try {
      const link=new URL(entry.url);
      if(!['https:','http:'].includes(link.protocol) || link.username || link.password || link.port)continue;
      link.protocol='https:';
      const href=link.href;
      if(seen.has(href))continue;
      seen.add(href);
      urls.push(href);
    } catch { /* Skip malformed links. */ }
  }
  const homepages=urls.filter(href=>new URL(href).pathname==='/');
  const rank=href=>new URL(href).hostname.startsWith('www.')?0:1;
  const references=urls.filter(href=>new URL(href).pathname!=='/');
  return {source:'Tautan artikel Wikipedia',urls:[...homepages.sort((a,b)=>rank(a)-rank(b)).slice(0,12),...references.slice(0,12)]};
}
