import { request } from 'node:https';
import { Resolver } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const privateAddresses = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],
  ['172.16.0.0',12],['192.0.0.0',24],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3],
]) privateAddresses.addSubnet(address,bits);

export const supplierFault = (code,message) => Object.assign(new Error(message),{code,status:409});

function invalid(message) { throw supplierFault('SUPPLIER_CONFIG',message); }
const mapping = /^(?:\$|[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*)$/;
export const field = (value,path) => path==='$' ? value : path.split('.').reduce((item,key)=>item && Object.hasOwn(item,key) ? item[key] : undefined,value);
const parameter = 'sku|numericSku|quantity|reference|providerId|apiKey|maxUnitPrice|vars\\.[a-zA-Z][a-zA-Z0-9_]{0,31}';
const template = new RegExp('\\{\\{('+parameter+')\\}\\}','g');
const exactParameter = new RegExp('^\\{\\{('+parameter+')\\}\\}$');
const mapped = value => typeof value==='string' && mapping.test(value);
const uses = (step,name) => (step.path+JSON.stringify(step.query ?? {})+JSON.stringify(step.body ?? {})).includes('{{'+name+'}}');
const object = value => value && typeof value==='object' && !Array.isArray(value);
const headerName = name => /^[a-z][a-z0-9-]{0,60}$/i.test(name) && !/^(host|connection|content-length|transfer-encoding|content-type|upgrade|proxy-.*)$/i.test(name);
const scalar = value => typeof value==='string' || typeof value==='boolean' || Number.isFinite(value);

function requestConfig(step) {
  return object(step) && ['GET','POST'].includes(step.method) &&
    typeof step.path==='string' && /^\/(?!\/)/.test(step.path) && !/[\\#\r\n]/.test(step.path) &&
    !(step.method==='GET' && step.body!==undefined) &&
    (step.bodyType===undefined || ['json','form'].includes(step.bodyType)) &&
    (step.bodyType!=='form' || object(step.body) && Object.values(step.body).every(scalar)) &&
    (step.query===undefined || object(step.query) && Object.values(step.query).every(scalar)) &&
    (step.headers===undefined || object(step.headers) &&
      Object.entries(step.headers).every(([name,value])=>headerName(name) && typeof value==='string' && !/[\r\n]/.test(value)));
}

function preparation(steps,label) {
  if (steps===undefined) return;
  if (!Array.isArray(steps) || steps.length>3 || steps.some(step=>!requestConfig(step) ||
      !object(step.capture) || !Object.keys(step.capture).length ||
      Object.entries(step.capture).some(([name,path])=>!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(name) || !mapped(path)))) {
    invalid('Periksa request pendahuluan '+label+' dan pemetaan capture. Maksimal tiga langkah.');
  }
}

export function profileFrom(input) {
  let profile;
  try { profile=JSON.parse(input); } catch { invalid('Kirim konfigurasi dalam format JSON.'); }
  if (!profile || typeof profile !== 'object' || typeof profile.name!=='string' || !profile.name.trim() || profile.name.length>60) invalid('Isi name (maksimal 60 karakter).');
  let base;
  try { base=new URL(profile.baseUrl); } catch { invalid('Isi baseUrl HTTPS supplier.'); }
  if (base.protocol!=='https:' || base.username || base.password || base.search || base.hash || base.port || base.pathname!=='/' ||
      !base.hostname.includes('.') || isIP(base.hostname)) invalid('baseUrl harus berupa origin HTTPS dengan nama domain supplier.');
  const {apiKey='',authHeader,authPrefix=''}=profile;
  if (typeof apiKey!=='string' || apiKey.length>2000 || /[\r\n]/.test(apiKey) ||
      typeof authPrefix!=='string' || authPrefix.length>32 || /[\r\n]/.test(authPrefix) ||
      authHeader!==undefined && (typeof authHeader!=='string' || !headerName(authHeader))) invalid('Pengaturan autentikasi tidak valid.');
  preparation(profile.prepare,'bersama');
  const paths={
    balance:['amount'],catalog:['items','sku','price','stock'],purchase:['state','delivery'],status:['state','delivery'],
  };
  for (const [name,fields] of Object.entries(paths)) {
    const step=profile[name];
    if (!requestConfig(step) || (name==='purchase' && step.method!=='POST') ||
        !fields.every(key=>mapped(step[key]))) invalid('Periksa metode, path dan pemetaan field '+name+'.');
    preparation(step.before,name);
    if (name==='purchase' || name==='status') {
      if (![step.success,step.pending,step.failed].every(value=>typeof value==='string' && value.length && value.length<=60) ||
          new Set([step.success,step.pending,step.failed]).size!==3) invalid('Isi success, pending, dan failed yang berbeda pada '+name+'.');
      if (step.id!==undefined && !mapped(step.id)) invalid('Pemetaan ID transaksi tidak valid.');
      if ([step.deliveryItem,step.skipItem].some(value=>value!==undefined && !mapped(value)) ||
          step.requireItemCount!==undefined && typeof step.requireItemCount!=='boolean') invalid('Pemetaan isi kiriman tidak valid.');
    }
  }
  for (const prop of ['name','unitFee','children','parentName','tiers','tierQuantity','tierPrice']) {
    if (profile.catalog[prop]!==undefined && !mapped(profile.catalog[prop])) invalid('Pemetaan katalog tidak valid: '+prop+'.');
  }
  if (profile.catalog.tiers && (!profile.catalog.tierQuantity || !profile.catalog.tierPrice)) invalid('Isi field batas jumlah dan harga grosir.');
  if (profile.maxQuantity!==undefined && (!Number.isInteger(profile.maxQuantity) || profile.maxQuantity<1 || profile.maxQuantity>100)) invalid('maxQuantity harus 1–100.');
  if (profile.purchase.replayOnMissingId!==undefined && typeof profile.purchase.replayOnMissingId!=='boolean') invalid('replayOnMissingId harus true atau false.');
  if (!uses(profile.purchase,'reference')) invalid('Kirim {{reference}} pada langkah pembelian.');
  if (uses(profile.status,'providerId')) {
    if (!profile.purchase.id) invalid('Petakan ID supplier dari hasil pembelian.');
  } else if (!uses(profile.status,'reference')) invalid('Langkah status perlu {{reference}} atau {{providerId}}.');
  if (profile.purchase.replayOnMissingId && (!uses(profile.status,'providerId') || !uses(profile.purchase,'maxUnitPrice'))) {
    invalid('Retry dengan referensi yang sama memerlukan status dengan ID supplier dan batas modal di request pembelian.');
  }
  if (profile.purchase.replayOnMissingId && [profile.purchase.path,profile.purchase.query,profile.purchase.body]
      .some(value=>JSON.stringify(value ?? '').includes('{{vars.'))) invalid('Untuk retry, variabel dari langkah pendahuluan hanya boleh dipakai di header pembelian agar payload tetap sama.');
  if (profile.purchase.rejectedStatuses!==undefined && (!Array.isArray(profile.purchase.rejectedStatuses) ||
    profile.purchase.rejectedStatuses.some(code=>!Number.isInteger(code) || code<400 || code>499 || [408,425,429].includes(code)))) invalid('Status HTTP penolakan harus kode 4xx final.');
  if (profile.orderFee!==undefined && (!Number.isSafeInteger(profile.orderFee) || profile.orderFee<0)) invalid('orderFee harus bilangan rupiah nonnegatif.');
  return {...profile,baseUrl:base.origin,apiKey,authPrefix};
}

export function moneyValue(value) {
  const number = typeof value==='string' && /^\d+(?:\.0+)?$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || number<0) throw supplierFault('SUPPLIER_RESPONSE','Angka dari supplier tidak valid.');
  return number;
}

function interpolate(source,values,encode=false) {
  return source.replace(template,(_,name)=>{
    if (!Object.hasOwn(values,name)) throw supplierFault('SUPPLIER_CONFIG','Parameter supplier belum tersedia.');
    return encode ? encodeURIComponent(values[name]) : String(values[name]);
  });
}
function bodyFor(value,values) {
  if (typeof value==='string') {
    const exact=value.match(exactParameter);
    if (exact && Object.hasOwn(values,exact[1])) return values[exact[1]];
    return interpolate(value,values);
  }
  if (Array.isArray(value)) return value.map(item=>bodyFor(item,values));
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,bodyFor(item,values)]));
  return value;
}

export function supplierTemplate(profile,step,params={}) {
  const values={...params,apiKey:profile.apiKey};
  const url=new URL(interpolate(step.path,values,true),profile.baseUrl);
  if (url.origin!==profile.baseUrl) invalid('Endpoint harus berada pada domain supplier.');
  if (step.query) for (const [name,value] of Object.entries(bodyFor(step.query,values))) url.searchParams.set(name,String(value));
  const body=bodyFor(step.body,values);
  const form=step.bodyType==='form';
  const payload=body===undefined ? undefined : form ? new URLSearchParams(body).toString() : JSON.stringify(body);
  const headers={accept:'application/json'};
  if (profile.authHeader && profile.apiKey) headers[profile.authHeader.toLowerCase()]=profile.authPrefix+profile.apiKey;
  for (const [name,value] of Object.entries(step.headers ?? {})) {
    const expanded=interpolate(value,values);
    if (/[\r\n]/.test(expanded)) invalid('Header supplier mengandung karakter yang tidak valid.');
    headers[name.toLowerCase()]=expanded;
  }
  if (payload!==undefined) Object.assign(headers,{'content-type':form?'application/x-www-form-urlencoded':'application/json','content-length':Buffer.byteLength(payload)});
  return {url,payload,headers};
}

export async function supplierRequest(profile,step,params={}) {
  const {url,payload,headers}=supplierTemplate(profile,step,params);
  const lookup=await publicLookup(url);
  return new Promise((resolve,reject)=>{
    const failed=()=>reject(supplierFault('SUPPLIER_NETWORK','API supplier belum dapat dihubungi atau memberi respons yang tidak valid.'));
    const req=request(url,{method:step.method,headers,agent:false,autoSelectFamily:false,family:4,
      lookup,signal:AbortSignal.timeout(7000)},res=>{
      if (res.statusCode<200 || res.statusCode>=300) {
        res.destroy();
        return reject(Object.assign(supplierFault('SUPPLIER_HTTP','Supplier menolak request.'),{upstreamStatus:res.statusCode}));
      }
      const chunks=[];
      let size=0;
      res.on('error',failed);
      res.on('data',chunk=>{
        size+=chunk.length;
        if (size>1024*1024) { res.destroy(); return failed(); }
        chunks.push(chunk);
      });
      res.on('end',()=>{
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { failed(); }
      });
    });
    req.on('error',failed);
    req.end(payload);
  });
}

export async function publicLookup(url) {
  const {hostname}=url;
  if (url.protocol!=='https:' || url.username || url.password || url.port || !hostname.includes('.') || isIP(hostname)) {
    invalid('Gunakan URL HTTPS dari domain publik.');
  }
  const resolver=new Resolver({timeout:2000,tries:1});
  const addresses=await resolver.resolve4(hostname).catch(()=>[]);
  if (!addresses.length || addresses.some(address=>privateAddresses.check(address))) invalid('Domain harus mengarah ke alamat IPv4 publik.');
  return (_name,_options,callback)=>callback(null,addresses[0],4);
}
