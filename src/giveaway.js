import { date, money, orderStatus } from './admin/render.js';
import { renderMessage } from './ui.js';

const menuOption = {label:'Katalog utama',command:'/menu'};
const helpOption = {label:'Hubungi admin',command:'/chat'};

export class GiveawayNavigation {
  constructor(api,transport,config) { Object.assign(this,{api,transport,config,menus:transport.menus}); }

  async open(message,id,claim=false) {
    const {buyer,jid}=message;
    try {
      const result=claim ? {order:await this.api.claimGiveaway(id,buyer)} : await this.api.previewGiveaway(id,buyer);
      if (result.order) {
        const {order}=result;
        if (order.delivery_mode==='manual' && order.status==='processing') {
          await this.transport.text(this.config.adminId,renderMessage('ADMIN · GIVEAWAY',[
            `ID: ${order.id}\nPenerima: ${buyer.slice(3)}\nProduk: ${order.product}\nVarian: ${order.variant}\nJumlah: 1\nTotal: ${money(0)}`,
            this.transport.support ? 'Hadiah sudah diklaim. Penerima bisa membuka tiket lewat tombol Klaim Pesanan.' : 'Hadiah sudah diklaim. Hubungi penerima untuk mengirim barang, lalu tandai pesanan selesai.',
          ]),'giveaway:'+order.id+':manual',{buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction',audience:'admin'});
        }
        return this.orderCard(message,order);
      }
      const question=renderMessage('MAZY STORE · GIVEAWAY',[
        `Produk: ${result.product}\nVarian: ${result.variant}\nJumlah: 1\nTotal: ${money(0)}\nBerlaku sampai: ${date(result.expiresAt)} WIB`,
        result.deliveryMode==='auto'?'Barang dikirim otomatis ke chat ini setelah klaim berhasil.':'Admin akan menyiapkan barang setelah klaim berhasil.',
      ]);
      return this.menus.create(jid,{buyer,route:'giveaway',question,banner:false,options:[
        {type:'claim',id,label:'Klaim Hadiah',buttonText:'Klaim Hadiah'},
      ]});
    } catch (error) {
      if (![403,404,409].includes(error.status)) throw error;
      // Keep the original claim button available if stock is replenished or the active order is resolved.
      return this.transport.text(jid,error.message,'giveaway:'+message.id+':info');
    }
  }

  orderCard(message,order) {
    const instruction=order.status==='processing' ? order.delivery_mode==='manual' ?
      'Menunggu pengiriman admin. Kamu bisa menghubungi admin dari menu.' : 'Bot sedang menyiapkan pengiriman barang ke chat ini.' : '';
    return this.menus.create(message.jid,{buyer:message.buyer,route:'giveaway',banner:false,edit:message.menuCard,orderId:order.id,
      question:renderMessage('MAZY STORE · GIVEAWAY',[
        `ID Pesanan: ${order.id}\nProduk: ${order.product}\nVarian: ${order.variant}\nJumlah: 1\nTotal: ${money(0)}\nStatus: ${orderStatus(order)}`,instruction,
      ]),options:[...(this.transport.support?.orderOptions(order) || []),{type:'history',label:'Riwayat Giveaway',buttonText:'Riwayat Giveaway'},menuOption,helpOption],
    });
  }

  async history(message,items) {
    items ??= (await this.api.giveawayHistory(message.buyer)).items;
    return this.menus.create(message.jid,{buyer:message.buyer,route:'giveaway',banner:false,edit:message.menuCard,page:message.navigationPage,
      question:renderMessage('MAZY STORE · RIWAYAT GIVEAWAY',[items.length?'Pilih hadiah untuk melihat pesanan.':'Belum ada Giveaway yang diklaim.']),
      options:[...items.map(order=>({type:'order',id:order.id,label:order.product+' · '+order.variant+'\n'+order.id+' · '+orderStatus(order)})),menuOption,helpOption],
    });
  }

  async detail(message,id) {
    const order=await this.api.order(id);
    if (order.buyer!==message.buyer || !order.giveaway_id) return this.history(message);
    return this.orderCard(message,order);
  }
}
