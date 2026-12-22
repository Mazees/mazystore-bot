import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { telegramPlain } from '../ai-markdown.js';

const previewInterval=4000;
const privateCaption='Pratinjau browser dijeda karena halaman ini dapat menampilkan data sensitif.';
let placeholder;

export class BrowserPreview {
  constructor({client,chatId,getBrowser}) {
    Object.assign(this,{client,chatId,getBrowser,busy:0,generation:0,nextAt:0,retryAt:0});
  }

  async during(operation,label) {
    this.used=true;
    this.active=true;
    this.label=label;
    this.generation++;
    this.busy++;
    try {return await operation();}
    finally {
      this.busy--;
      if(!this.busy && this.active)await this.refresh();
      this.schedule();
    }
  }

  refresh() {
    if(this.inFlight)return this.inFlight;
    if(this.busy || this.disabled || Date.now()<this.nextAt || !this.getBrowser() || this.getBrowser()?.closing)return;
    clearTimeout(this.timer);
    this.timer=null;
    this.inFlight=this.update().finally(()=>{
      this.inFlight=null;
      this.schedule();
    });
    return this.inFlight;
  }

  schedule() {
    if(!this.active || this.disabled || this.busy || this.timer || this.inFlight)return;
    const browser=this.getBrowser();
    if(!browser || browser.closing)return;
    this.timer=setTimeout(()=>{
      this.timer=null;
      void this.refresh();
    },Math.max(0,this.nextAt-Date.now()));
    this.timer.unref();
  }

  async update({finalCaption}={}) {
    const earliest=finalCaption===undefined?this.nextAt:this.retryAt;
    if(this.busy || this.disabled || Date.now()<earliest)return false;
    const browser=this.getBrowser();
    if(!browser || browser.closing)return;
    this.nextAt=Date.now()+previewInterval;
    const generation=this.generation;
    try {
      const frame=await browser.previewFrame();
      if(!frame || browser!==this.getBrowser() || generation!==this.generation){
        if(!this.messageId)this.nextAt=Date.now()+450;
        return;
      }
      if(frame.restricted && !this.messageId)return;
      const image=frame.restricted ? await (placeholder ||= sharp({create:{
        width:640,height:360,channels:3,background:'#17212b',
      }}).png().toBuffer()) : frame.image;
      if(generation!==this.generation)return;
      const fingerprint=createHash('sha256').update(image).digest('hex');
      if(fingerprint===this.fingerprint)return;
      const caption=finalCaption ?? (frame.restricted?privateCaption:'Pratinjau browser · '+frame.host+'\n'+this.label);
      const parse_mode=finalCaption===undefined?undefined:'HTML';
      const target={chat_id:this.chatId};
      if(this.messageId){
        await this.writeCaption('editMessageMedia',{...target,message_id:this.messageId,
          media:{type:'photo',media:'attach://browser_frame',caption,parse_mode},browser_frame:image});
      } else {
        const message=await this.writeCaption('sendPhoto',{...target,photo:image,caption,parse_mode,protect_content:true,disable_notification:true});
        this.messageId=message.message_id;
      }
      this.fingerprint=fingerprint;
      this.restricted=frame.restricted;
      return true;
    } catch(error) {
      if(error.retryAfter){
        this.retryAt=Date.now()+error.retryAfter;
        this.nextAt=Math.max(this.nextAt,this.retryAt);
      }
      if(error.editUnavailable || error.blocked || (error.uncertain && !this.messageId))this.disabled=true;
    }
  }

  async writeCaption(method,payload) {
    try {return await this.client.call(method,payload,5000);}
    catch(error){
      if(error.notModified)return;
      if(!error.entityParseError)throw error;
      const target=payload.media || payload;
      const fallback={caption:telegramPlain(target.caption),parse_mode:undefined};
      return this.client.call(method,payload.media?{...payload,media:{...target,...fallback}}:{...payload,...fallback},5000);
    }
  }

  async finish(status,finalCaption) {
    this.active=false;
    clearTimeout(this.timer);
    this.timer=null;
    await this.inFlight;
    if(!this.used || this.disabled)return false;
    if(finalCaption!==undefined && status!=='Dihentikan' && await this.update({finalCaption}))return true;
    if(!this.messageId && status!=='Dihentikan')await this.refresh();
    if(!this.messageId || this.disabled || Date.now()<this.retryAt)return false;
    const caption=finalCaption ?? (this.restricted?privateCaption:'Pratinjau browser · '+status);
    try {
      await this.writeCaption('editMessageCaption',{chat_id:this.chatId,message_id:this.messageId,caption,
        parse_mode:finalCaption===undefined?undefined:'HTML'});
      return finalCaption!==undefined;
    } catch {return false;}
  }
}
