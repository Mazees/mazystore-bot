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
const template = /\{\{(sku|quantity|reference|providerId|apiKey)\}\}/g;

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
      authHeader!==undefined && !/^(authorization|[a-z][a-z0-9-]{0,60})$/i.test(authHeader) ||
      authHeader && /^(host|connection|content-length|transfer-encoding|content-type)$/i.test(authHeader)) invalid('Pengaturan autentikasi tidak valid.');
  const paths={
    balance:['amount'],catalog:['items','sku','price','stock'],purchase:['state','delivery'],status:['state','delivery'],
  };
  for (const [name,fields] of Object.entries(paths)) {
    const step=profile[name];
    if (!step || !['GET','POST'].includes(step.method) || (name==='purchase' && step.method!=='POST') ||
        typeof step.path!=='string' || !/^\/(?!\/)/.test(step.path) || /[\\#\r\n]/.test(step.path) ||
        step.method==='GET' && step.body!==undefined || !fields.every(key=>typeof step[key]==='string' && mapping.test(step[key]))) invalid('Periksa metode, path dan pemetaan field '+name+'.');
    if (name==='purchase' || name==='status') {
      if (![step.success,step.pending,step.failed].every(value=>typeof value==='string' && value.length && value.length<=60) ||
          new Set([step.success,step.pending,step.failed]).size!==3) invalid('Isi success, pending, dan failed yang berbeda pada '+name+'.');
      if (step.id!==undefined && (typeof step.id!=='string' || !mapping.test(step.id))) invalid('Pemetaan ID transaksi tidak valid.');
      if (!(step.path+JSON.stringify(step.body ?? {})).includes('{{reference}}')) invalid('Kirim {{reference}} pada '+name+' untuk rekonsiliasi order.');
    }
  }
  if (profile.catalog.name!==undefined && (typeof profile.catalog.name!=='string' || !mapping.test(profile.catalog.name))) invalid('Pemetaan nama katalog tidak valid.');
  if (profile.catalog.unitFee!==undefined && (typeof profile.catalog.unitFee!=='string' || !mapping.test(profile.catalog.unitFee))) invalid('Pemetaan biaya supplier tidak valid.');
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
    const exact=value.match(/^\{\{(sku|quantity|reference|providerId|apiKey)\}\}$/);
    if (exact && Object.hasOwn(values,exact[1])) return values[exact[1]];
    return interpolate(value,values);
  }
  if (Array.isArray(value)) return value.map(item=>bodyFor(item,values));
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,bodyFor(item,values)]));
  return value;
}

export async function supplierRequest(profile,step,params={}) {
  const values={...params,apiKey:profile.apiKey};
  const url=new URL(interpolate(step.path,values,true),profile.baseUrl);
  if (url.origin!==profile.baseUrl) invalid('Endpoint harus berada pada domain supplier.');
  const payload=step.body===undefined ? undefined : JSON.stringify(bodyFor(step.body,values));
  const {hostname}=url;
  const resolver=new Resolver({timeout:2000,tries:1});
  const addresses=await resolver.resolve4(hostname).catch(()=>[]);
  if (!addresses.length || addresses.some(address=>privateAddresses.check(address))) invalid('Domain supplier harus mengarah ke alamat IPv4 publik.');
  const headers={Accept:'application/json'};
  if (profile.authHeader && profile.apiKey) headers[profile.authHeader]=profile.authPrefix+profile.apiKey;
  if (payload!==undefined) Object.assign(headers,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)});
  return new Promise((resolve,reject)=>{
    const failed=()=>reject(supplierFault('SUPPLIER_NETWORK','API supplier belum dapat dihubungi atau memberi respons yang tidak valid.'));
    const req=request(url,{method:step.method,headers,agent:false,autoSelectFamily:false,family:4,
      lookup:(_name,_options,callback)=>callback(null,addresses[0],4),signal:AbortSignal.timeout(7000)},res=>{
      if (res.statusCode<200 || res.statusCode>=300) { res.destroy(); return failed(); }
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
