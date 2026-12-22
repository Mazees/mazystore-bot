import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, isIP } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { publicLookup } from '../supplier-profile.js';

let queue = Promise.resolve();
const localBinary=join(homedir(),'.local','bin','lightpanda');

async function browserPort() {
  const server = createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port}=server.address();
  await new Promise(resolve=>server.close(resolve));
  return port;
}

export async function browserUrl(value) {
  let url;
  try { url=new URL(value); } catch { throw new Error('Masukkan URL HTTPS yang lengkap.'); }
  await publicLookup(url);
  return url;
}

const publicHttps = value => {
  try {
    const url=new URL(value);
    return url.protocol==='https:' && !url.username && !url.password && !url.port && !isIP(url.hostname.replace(/^\[|\]$/g,'')) && url.hostname.includes('.');
  } catch { return false; }
};

async function socketFor(port,signal) {
  for(let attempt=0;attempt<30;attempt++){
    try {
      const response=await fetch('http://127.0.0.1:'+port+'/json/version',{signal});
      if(response.ok){
        const {webSocketDebuggerUrl}=await response.json();
        const address=new URL(webSocketDebuggerUrl);
        if(address.hostname!=='127.0.0.1' || address.port!==String(port))throw new Error('Alamat CDP lokal tidak valid.');
        const socket=new WebSocket(address);
        const abort=()=>socket.close();
        signal.addEventListener('abort',abort,{once:true});
        try { await once(socket,'open',{signal}); return socket; }
        finally { signal.removeEventListener('abort',abort); }
      }
    } catch(error) { if(signal.aborted)throw error; }
    await delay(100,undefined,{signal});
  }
  throw new Error('Lightpanda belum siap. Periksa instalasinya di server.');
}

export class AgentBrowser {
  constructor({binary=process.env.LIGHTPANDA_BIN || (existsSync(localBinary)?localBinary:'lightpanda'),proxy}={}) {
    Object.assign(this,{binary,proxy,tabs:new Map(),jobs:new Map(),writes:new Map(),next:0});
  }

  async start(signal) {
    signal.throwIfAborted();
    const preceding=queue;
    let release;
    const slot=new Promise(resolve=>{release=resolve;});
    queue=preceding.then(()=>slot);
    await preceding;
    try {
      signal.throwIfAborted();
      const port=await browserPort();
      const args=['serve','--host','127.0.0.1','--port',String(port),'--cdp-max-connections','1',
        '--block-private-networks','--block-urls','http://*','--load-resources','stylesheet','--http-timeout','8000','--http-max-response-size','4194304',
        '--v8-max-heap-mb','128','--watchdog-ms','5000','--log-level','error'];
      if(this.proxy)args.push('--http-proxy',this.proxy);
      const child=this.child=spawn(this.binary,args,{
        stdio:'ignore',env:{PATH:process.env.PATH,LIGHTPANDA_DISABLE_TELEMETRY:'true'},
      });
      this.exited=new Promise(resolve=>child.once('close',()=>{release();resolve();}));
      await once(child,'spawn',{signal});
      this.lifetime=new AbortController();
      this.timer=setTimeout(()=>void this.close(),180000);
      this.timer.unref();
      const deadline=AbortSignal.any([signal,this.lifetime.signal,AbortSignal.timeout(5000)]);
      this.socket=await socketFor(port,deadline);
      this.socket.addEventListener('message',event=>this.receive(event));
      this.socket.addEventListener('close',()=>void this.close());
      await this.newTab();
    } catch(error) {
      if(this.child) await this.close(); else release();
      if(error.code==='ENOENT')throw new Error('Lightpanda belum terpasang di server.');
      throw error;
    }
  }

  async close() {
    if(this.closing)return this.closing;
    clearTimeout(this.timer);
    this.lifetime?.abort();
    this.socket?.close();
    this.child?.kill('SIGKILL');
    this.closing=Promise.resolve().then(async()=>{
      await this.exited;
      if(this.files)await rm(this.files,{recursive:true,force:true});
    });
    return this.closing;
  }

  receive(event) {
    let message;
    try { message=JSON.parse(event.data); } catch { return; }
    if(message.id){
      const reply=this.jobs.get(message.id);
      if(reply){
        if(message.error)reply.reject(new Error('Lightpanda: '+String(message.error.message).slice(0,120)));
        else reply.resolve(message.result);
      }
    }
    if(message.method!=='Fetch.requestPaused')return;
    const {requestId,request}=message.params;
    const session=message.sessionId;
    const {method,url}=request;
    const canRead=publicHttps(url) && ['GET','HEAD','OPTIONS'].includes(method);
    if(!canRead && publicHttps(url) && this.writes.size<4){
      const target=new URL(url);
      this.writes.set(requestId,{session,method,destination:target.origin+target.pathname});
      return;
    }
    void this.call(canRead?'Fetch.continueRequest':'Fetch.failRequest',
      canRead?{requestId}:{requestId,errorReason:'BlockedByClient'},session).catch(()=>void this.close());
  }

  async call(method,params={},sessionId) {
    this.lifetime.signal.throwIfAborted();
    if(this.socket.readyState!==WebSocket.OPEN)throw new Error('Sesi browser sudah ditutup.');
    const id=++this.next;
    const signal=AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(8500)]);
    let abort;
    try {
      return await new Promise((resolve,reject)=>{
        abort=()=>reject(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
        this.jobs.set(id,{resolve,reject});
        this.socket.send(JSON.stringify({id,method,params,sessionId}));
      });
    } finally {
      this.jobs.delete(id);
      signal.removeEventListener('abort',abort);
    }
  }

  page(method,params) { return this.call(method,params,this.tabs.get(this.tab)); }

  async newTab() {
    if(this.tabs.size>=4)throw new Error('Sesi ini sudah memiliki empat tab.');
    const {targetId}=await this.call('Target.createTarget',{url:'about:blank'});
    const {sessionId}=await this.call('Target.attachToTarget',{targetId,flatten:true});
    await this.call('Fetch.enable',{patterns:[{urlPattern:'*'}]},sessionId);
    await this.call('Page.enable',{},sessionId);
    this.tabs.set(targetId,sessionId);
    this.tab=targetId;
    return {tab:targetId};
  }

  async evaluate(fn,...args) {
    const expression='('+fn.toString()+')('+args.map(value=>JSON.stringify(value)).join(',')+')';
    const {result,exceptionDetails}=await this.page('Runtime.evaluate',{expression,returnByValue:true});
    if(exceptionDetails)throw new Error('Elemen atau kondisi halaman tidak bisa diproses.');
    return result?.value;
  }

  async previewFrame() {
    const tab=this.tab;
    const state=()=>this.evaluate(()=>{
      const url=new URL(location.href);
      const privatePath=/(?:^|\/)(?:login|signin|sign-in|sign_up|signup|oauth|authorize|account|checkout|payment|otp)(?:\/|$)/i.test(url.pathname);
      const privateQuery=[...url.searchParams.keys()].some(key=>/token|secret|password|otp|api.?key|^(?:code|session)$/i.test(key));
      const privateField=document.querySelector('input[type=password], [autocomplete=one-time-code], iframe[src*="captcha"], [class*="captcha"], [name*="otp" i]');
      const enteredValue=[...document.querySelectorAll('input, textarea, select, [contenteditable=true]')].some(node=>{
        if(node.type==='file')return Boolean(node.files?.length);
        if(node.type==='hidden')return false;
        if(node.isContentEditable)return Boolean(node.textContent?.trim());
        if(node.tagName==='SELECT')return [...node.options].some(option=>option.selected && !option.defaultSelected) && node.selectedIndex!==0;
        return Boolean(node.value && node.value!==node.defaultValue);
      });
      return {url:url.href,host:url.hostname,publicPage:url.protocol==='https:' && document.readyState!=='loading',
        restricted:Boolean(privatePath || privateQuery || privateField || enteredValue)};
    });
    const before=await state();
    if(this.previewHidden || before.restricted)return {restricted:true};
    if(!before.publicPage)return null;
    const {data}=await this.page('Page.captureScreenshot',{format:'png',
      clip:{x:0,y:0,width:1920,height:1080,scale:0.5625}});
    const after=await state();
    if(this.previewHidden || after.restricted)return {restricted:true};
    if(tab!==this.tab || before.url!==after.url || !after.publicPage || typeof data!=='string' || data.length>1400000)return null;
    const image=Buffer.from(data,'base64');
    if(!image.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return null;
    return {image,host:after.host};
  }

  async upload(selector,buffer,name) {
    await this.page('DOM.enable');
    const {root:{nodeId}}=await this.page('DOM.getDocument');
    const {nodeId:input}=await this.page('DOM.querySelector',{nodeId,selector});
    if(!input)throw new Error('Input file tidak ditemukan.');
    this.files ||= await mkdtemp(join(tmpdir(),'mazy-browser-'));
    const folder=await mkdtemp(join(this.files,'file-'));
    const filename=basename(name || 'attachment').replace(/[^a-zA-Z0-9._-]/g,'_');
    const path=join(folder,!filename || /^\.{1,2}$/.test(filename)?'attachment':filename);
    await writeFile(path,buffer,{mode:0o600,flag:'wx'});
    this.previewHidden=true;
    await this.page('DOM.setFileInputFiles',{nodeId:input,files:[path]});
    return {message:'File sudah dipilih pada halaman.'};
  }

  async action({action,url,tab,selector,value,requestId}) {
    if(this.closing)throw new Error('Sesi browser sudah berakhir. Buka halaman kembali.');
    if(action==='new_tab')return this.newTab();
    if(action==='switch_tab'){
      if(!this.tabs.has(tab))throw new Error('ID tab tidak ditemukan.');
      this.tab=tab;
      return {tab};
    }
    if(action==='tabs')return {tabs:[...this.tabs.keys()],active:this.tab};
    if(action==='open'){
      const target=await browserUrl(url);
      const navigation=await this.page('Page.navigate',{url:target.href});
      if(navigation.errorText)throw new Error('Halaman gagal dimuat oleh Lightpanda.');
      this.previewHidden=false;
      return {tab:this.tab,message:'Halaman dibuka. Gunakan inspect untuk membaca isi.'};
    }
    if(action==='back'){
      const {entries,currentIndex}=await this.page('Page.getNavigationHistory');
      const previous=entries[currentIndex-1];
      if(!previous)throw new Error('Tidak ada riwayat sebelumnya.');
      await this.page('Page.navigateToHistoryEntry',{entryId:previous.id});
      return {message:'Kembali ke halaman sebelumnya.'};
    }
    if(action==='inspect'){
      const page=await this.evaluate(()=>{
        const sensitive=Boolean(document.querySelector('input[type=password], input[autocomplete=one-time-code]'));
        const controls=[...document.querySelectorAll('a[href], button, summary, input, select, textarea, [role=button], [role=tab]')].slice(0,120)
          .filter(node=>node.type!=='hidden')
          .map(node=>({tag:node.tagName.toLowerCase(),id:node.id || undefined,name:node.name || undefined,
            type:node.getAttribute('type') || undefined,role:node.getAttribute('role') || undefined,
            label:(node.getAttribute('aria-label') || node.textContent || node.placeholder || '').trim().slice(0,140),
            href:node.tagName==='A' && /^https:\/\//.test(node.href)?node.href:undefined}));
        return {url:location.href,title:document.title,sensitive,
          text:sensitive?'Halaman meminta login atau OTP.':(document.body?.innerText || document.body?.textContent || '').trim().slice(0,19000),controls:sensitive?[]:controls};
      });
      return {...page,pendingRequests:[...this.writes].map(([id,{method,destination}])=>({id,method,destination}))};
    }
    if(action==='approve_request'){
      const request=this.writes.get(requestId);
      if(!request)throw new Error('Permintaan web sudah berakhir.');
      this.writes.delete(requestId);
      await this.call('Fetch.continueRequest',{requestId},request.session);
      return {message:'Permintaan diteruskan ke situs. Periksa halaman untuk memastikan hasil.'};
    }
    if(action==='wait'){
      for(let attempt=0;attempt<20;attempt++){
        if(await this.evaluate(query=>query ? Boolean(document.querySelector(query)) : document.readyState==='complete',selector || ''))return {message:'Halaman atau elemen siap.'};
        await delay(250,undefined,{signal:this.lifetime.signal});
      }
      throw new Error('Elemen belum muncul setelah menunggu.');
    }
    if(action==='scroll'){
      const amount=Math.max(-1600,Math.min(1600,Number(value)||600));
      await this.evaluate(pixels=>window.scrollBy(0,pixels),amount);
      return {message:'Halaman digulir.'};
    }
    if(!selector)throw new Error('Sertakan selector elemen dari halaman.');
    if(action==='type' || action==='select')this.previewHidden=true;
    const result=await this.evaluate((kind,query,input)=>{
      const node=document.querySelector(query);
      if(!node)return {error:'Elemen tidak ditemukan.'};
      if(document.querySelector('input[type=password], input[autocomplete=one-time-code]'))return {error:'Halaman meminta login atau OTP.'};
      if(kind==='click'){
        if(node.closest('a[download], input[type=file]'))return {error:'Untuk file, gunakan download atau upload.'};
        const anchor=node.closest('a[href]');
        if(anchor && !/^https:\/\//.test(anchor.href))return {error:'Tautan ini bukan URL HTTPS.'};
        if(anchor?.target==='_blank'){
          return {link:anchor.href};
        }
        node.click();
      } else if(kind==='type' || kind==='select'){
        const activeForm=node.closest('form');
        if(!['INPUT','TEXTAREA','SELECT'].includes(node.tagName) || ['password','hidden','file','submit'].includes(node.type) ||
          /pass(word)?|secret|token|otp|api.?key/i.test(node.name || node.id || ''))return {error:'Kolom ini perlu diisi langsung oleh admin.'};
        if(activeForm && activeForm.method==='get')return {error:'Form GET harus dijalankan langsung oleh admin.'};
        if(kind==='select' && node.tagName!=='SELECT')return {error:'Pilih elemen dropdown.'};
        node.value=input;
        node.dispatchEvent(new Event('input',{bubbles:true}));
        node.dispatchEvent(new Event('change',{bubbles:true}));
      } else return {error:'Aksi browser tidak dikenal.'};
      return {message:'Kontrol dijalankan. Gunakan inspect untuk melihat hasil.'};
    },action,selector,value ?? '');
    if(result?.error)throw new Error(result.error);
    if(result?.link){
      await browserUrl(result.link);
      await this.newTab();
      return this.action({action:'open',url:result.link});
    }
    return result;
  }
}
