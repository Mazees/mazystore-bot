import { catalogIcon } from './catalog-icon.js';
import { richMenu } from './rich-menu.js';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { telegramActionLink } from './telegram.js';

const mutates = option => ['sendPromotion','quantityCheckout','confirmDelete','cancelBroadcast','retry','toggleTestimonial','createOpenGiveaway','revokeGiveaway','assignCatalogGroup'].includes(option.type) || option.type === 'variantAction' && option.id !== 'delete' || option.type === 'orderAction' && !['contact','post'].includes(option.id) || ['approve','reject_proof','complete','refund','refund_complete','cancel','clear_cancel'].includes(option.id) || ['/done','/batal','/setujui'].includes(option.command);
const navigation = o => ['back','home','help'].includes(o.type) || ['/menu','/kembali','/chat'].includes(o.command);
const style = o => typeof o.inStock==='boolean' ? (o.inStock?'success':'danger') : /hapus|batalkan|refund|kosong|nonaktifkan/i.test(o.label) ? 'danger' : /setujui|selesai|ready|aktifkan|posting/i.test(o.label) ? 'success' : 'primary';
const pageSize = 10;
const optionTitle = label => label.trim().split('\n')[0].replace(/[*~]/g,'').trim();

export class InteractiveMenu {
  constructor(local, transport) {this.local=local;this.transport=transport;}
  async create(jid, menu, image = null) {
    const link=menu.url || (!menu.keepLinks && telegramActionLink(menu.question));
    const question=link?menu.question.replace(link,'').trim():menu.question;
    const token=randomBytes(16).toString('hex');
    const items=menu.options.map((option,index)=>({option,index}));
    const groupButton=option=>menu.route==='buyer' && option.type==='catalogGroup';
    const content=items.filter(({option})=>!option.buttonOnly && !groupButton(option) && !navigation(option));
    const actions=items.filter(({option})=>option.buttonOnly || groupButton(option));
    const nav=items.filter(({option})=>!option.buttonOnly && navigation(option));
    const pages=Math.max(1,Math.ceil(content.length/pageSize));
    const page=Math.max(0,Math.min(menu.page || 0,pages-1));
    const startIndex=page*pageSize;
    const isCatalogDetail=menu.route==='buyer' && menu.view?.stage==='variant' ||
      menu.route==='admin' && menu.view?.screen==='variants';
    const isCatalog=isCatalogDetail || menu.route==='buyer' && ['menu','catalogGroup'].includes(menu.view?.stage) ||
      menu.route==='admin' && ['categories','catalogGroup'].includes(menu.view?.screen);
    const shown=content.slice(startIndex,startIndex+pageSize).map((item,index)=>({...item,number:(isCatalog?startIndex:0)+index+1}));
    const named=menu.route==='admin' || menu.route==='order';
    const descriptions=shown.map(({option,number},index)=>{
      const [title,...details]=option.label.trim().split('\n').map(line=>line.trim()).filter(Boolean);
      const heading='*['+number+'] '+title.replace(/\*/g,'')+'*';
      if(named && !isCatalog){
        return details.length || optionTitle(option.label).length>48 ? [`*${optionTitle(option.label)}*`,...details].join('\n') : '';
      }
      return details.length
        ? ['┌  '+heading,...details.map((line,i)=>(i===details.length-1?'└  ':'│  ')+line)].join('\n')
        : (index===shown.length-1?'└  ':'├  ')+heading;
    });
    const listing=descriptions.filter(Boolean).join(shown.some(({option})=>option.label.includes('\n'))?'\n\n':'\n');
    const section=named || menu.route==='buyer' ? listing : listing ? '*PILIHAN MENU*\n────────────────────\n'+listing : '';
    const body=menu.layout==='quantity'?question.trim():[question.trim(),section,pages>1?'Halaman '+(page+1)+' / '+pages:''].filter(Boolean).join('\n\n');
    const richHtml=richMenu(question,menu.layout==='quantity'?[]:shown,menu.footer,pages>1?'Halaman '+(page+1)+' / '+pages:'');
    const text=[body,menu.footer].filter(Boolean).join('\n\n')+(named?'':'\n\n━━━━━━━━━━━━━━━━━━━━');
    const keyboard=[];
    const itemButton = (option,index,text) => ({
      text,style:style(option),
      ...(option.url ? {url:option.url} : {callback_data:'m:'+token+':'+index}),
    });
    const displayed=shown.map(({option,index,number})=>{
      const title=optionTitle(option.label);
      const shortTitle=title.length>48 ? [...title].slice(0,47).join('')+'…' : title;
      const namedLabel=isCatalog ? number+'. '+shortTitle : shortTitle;
      return itemButton(option,index,option.buttonText || (named && namedLabel ? namedLabel : '['+number+']'));
    });
    const columns=named ? (displayed.every(button=>button.text.length<=24)?2:1) : 4;
    for(let start=0;start<displayed.length;start+=columns)keyboard.push(displayed.slice(start,start+columns));
    if(pages>1)keyboard.push([...(page?[{text:'Sebelumnya',style:'primary',callback_data:'m:'+token+':p'+(page-1)}]:[]),...(page+1<pages?[{text:'Berikutnya',style:'primary',callback_data:'m:'+token+':p'+(page+1)}]:[])]);
    for(let i=0;i<actions.length;i+=2)keyboard.push(actions.slice(i,i+2).map(({option,index})=>itemButton(option,index,option.label)));
    for(let i=0;i<nav.length;i+=2)keyboard.push(nav.slice(i,i+2).map(({option,index})=>({text:option.label.split('\n')[0],style:'primary',callback_data:'m:'+token+':'+index})));
    if(menu.layout==='quantity') {
      keyboard.length=0;
      for(const {option,index} of items) {
        const row=option.row || 0;
        if(!keyboard[row])keyboard[row]=[];
        keyboard[row].push({text:option.label,style:option.type==='quantityCheckout'?'success':'primary',callback_data:'m:'+token+':'+index});
      }
    }
    if(link)keyboard.unshift([{text:menu.urlLabel || (/CLAIM/.test(question)?'CLAIM':/HUBUNGI BUYER/.test(question)?'Hubungi buyer':'Hubungi admin'),url:link,style:'success'}]);
    const username=this.transport.client?.me?.username;
    if(isCatalogDetail && menu.view.categoryId && username){
      keyboard.push([{text:'Salin Link Katalog',copy_text:{text:'https://t.me/'+username+'?start=katalog_'+menu.view.categoryId}}]);
    }
    const usesCatalogIcon=isCatalogDetail || menu.route==='buyer' && ['quantity','quantity_custom'].includes(menu.view?.stage) || menu.route==='admin' && menu.view?.screen==='variant';
    if(usesCatalogIcon){
      const slug=this.local.authGet('catalog-icon:'+menu.view.categoryId);
      if(slug){try{image=await catalogIcon(slug);}catch{ /* Use the default banner when the icon service fails. */ }}
    }
    const {question:ignoredQuestion,footer:ignoredFooter,edit,...reference}=menu;
    // Persist ownership before sending; only a trusted callback from this chat can bind an uncertain send.
    const assetKey=image && menu.route==='buyer' && menu.view?.stage==='variant' ? 'catalog-image:'+menu.view.categoryId : image || menu.banner === false ? undefined : 'menu-banner';
    const record={owner:menu.buyer,jid,menu:reference,done:[],id:null,kind:null,assetKey};
    this.local.authSet('menu:'+token,record);
    const sent=await this.transport.send(jid,{text,richHtml,image:image || (menu.banner === false ? undefined : await readFile(new URL('../assets/menu-banner.png',import.meta.url))),assetKey,markup:{inline_keyboard:keyboard},edit});
    this.local.authSet('menu:'+token,{...record,id:sent.id,kind:sent.kind,fileId:sent.fileId});
    this.local.authSet('menu-message:'+jid+':'+sent.id,{kind:'menu',menu_token:menu.token || token});
    return {...sent,menuToken:token};
  }
  updateOrder(message,order) {
    if(!message.menuToken)return;
    const key='menu:'+message.menuToken,record=this.local.authGet(key);
    if(record?.menu.orderId===order.id)this.local.authSet(key,{...record,menu:{...record.menu,status:order.status,version:order.version}});
  }
  async choose(message,onChoose) {
    const match=message.buttonReply?.match(/^m:([a-f0-9]{32}):(p\d+|\d+)$/), record=match&&this.local.authGet('menu:'+match[1]);
    if(!record || record.owner!==message.buyer || record.jid!==message.jid || record.id && String(record.id)!==String(message.cardId))return this.transport.text(message.jid,'Pilihan tidak dikenali atau bukan milikmu. Buka /start atau /admin. Tidak ada perubahan pesanan.',message.id+':invalid-menu');
    const key='menu:'+match[1];
    if(!record.id){record.id=String(message.cardId);record.kind=message.cardKind;this.local.authSet(key,record);}
    const menuCard={id:record.id,kind:record.kind,fileId:record.fileId,assetKey:record.assetKey};
    if(match[2].startsWith('p'))return onChoose(record,-1,{...message,refreshMenu:true,navigationPage:Number(match[2].slice(1)),menuCard});
    const index=Number(match[2]),option=record.menu.options[index];
    if(!option || option.url)return;
    const repeated=record.done.includes(index);
    await onChoose(record,index,{...message,menuCard,actionKey:'menu:'+match[1]+':'+index,repeated});
    if(mutates(option)&&!repeated)this.local.authSet(key,{...record,done:[...record.done,index]});
  }
}

