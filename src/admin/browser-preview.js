import { createHash } from 'node:crypto';
import sharp from 'sharp';

const previewInterval=4000;
const privateCaption='Pratinjau browser dijeda karena halaman ini dapat menampilkan data sensitif.';
let placeholder;

export class BrowserPreview {
  constructor({client,chatId,getBrowser}) {
    Object.assign(this,{client,chatId,getBrowser,busy:0,generation:0,nextAt:0});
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
      this.schedule();
    }
  }

  schedule() {
    if(!this.active || this.disabled || this.busy || this.timer || this.inFlight || !this.getBrowser())return;
    this.timer=setTimeout(()=>{
      this.timer=null;
      this.inFlight=this.update().finally(()=>{
        this.inFlight=null;
        this.schedule();
      });
    },Math.max(0,this.nextAt-Date.now()));
    this.timer.unref();
  }

  async update() {
    if(this.busy || this.disabled || Date.now()<this.nextAt)return;
    const browser=this.getBrowser();
    if(!browser || browser.closing)return;
    this.nextAt=Date.now()+previewInterval;
    const generation=this.generation;
    try {
      const frame=await browser.previewFrame();
      if(!frame || browser!==this.getBrowser() || generation!==this.generation)return;
      if(frame.restricted && !this.messageId)return;
      const image=frame.restricted ? await (placeholder ||= sharp({create:{
        width:640,height:360,channels:3,background:'#17212b',
      }}).png().toBuffer()) : frame.image;
      if(generation!==this.generation)return;
      const fingerprint=createHash('sha256').update(image).digest('hex');
      if(fingerprint===this.fingerprint)return;
      const caption=frame.restricted?privateCaption:'Pratinjau browser · '+frame.host+'\n'+this.label;
      const target={chat_id:this.chatId};
      if(this.messageId){
        await this.client.call('editMessageMedia',{...target,message_id:this.messageId,
          media:{type:'photo',media:'attach://browser_frame',caption},browser_frame:image},5000);
      } else {
        const message=await this.client.call('sendPhoto',{...target,photo:image,caption,protect_content:true,disable_notification:true},5000);
        this.messageId=message.message_id;
      }
      this.fingerprint=fingerprint;
      this.restricted=frame.restricted;
    } catch(error) {
      if(error.retryAfter)this.nextAt=Math.max(this.nextAt,Date.now()+error.retryAfter);
      if(error.editUnavailable || error.blocked || (error.uncertain && !this.messageId))this.disabled=true;
    }
  }

  async finish(status) {
    this.active=false;
    clearTimeout(this.timer);
    this.timer=null;
    await this.inFlight;
    if(!this.messageId && this.used && status!=='Dihentikan')await this.update();
    if(!this.messageId || this.disabled)return;
    const caption=this.restricted?privateCaption:'Pratinjau browser · '+status;
    await this.client.call('editMessageCaption',{chat_id:this.chatId,message_id:this.messageId,caption},5000).catch(()=>{});
  }
}
