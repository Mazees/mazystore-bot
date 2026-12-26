import { isManualOrder } from './fulfillment.js';
import { claimMessage } from './contact.js';
import { deliveryPayload } from './delivery-message.js';
import { randomBytes } from 'node:crypto';
import { encryptStock, decryptStock } from './inventory.js';
import { renderMessage } from './ui.js';
import { Testimonials } from './testimonials.js';

export class AutoDelivery {
  constructor(api, transport, local, config) {
    this.api=api;this.transport=transport;this.local=local;this.config=config;
    this.running=false;this.requested=false;this.testimonials=new Testimonials(local,transport);
  }
  async notifyManual(order) {
    const context={buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction'};
    await this.transport.text(this.config.adminId,
      renderMessage('ADMIN · PESANAN',[`ID: ${order.id}
Penyerahan: Manual`,'Saldo supplier kurang. Serahkan barang melalui alur manual, lalu tandai pesanan Selesai.']),
      'supplier:'+order.id+':manual:admin',{...context,audience:'admin'});
    await this.transport.text(order.buyer,claimMessage(order,Boolean(this.transport.support)),
      'supplier:'+order.id+':manual:buyer',{...context,audience:'buyer'});
  }
  async tick() {
    if(this.running || !this.transport.client || this.transport.draining)return;
    this.running=true;this.requested=false;
    try {
      const {orders}=await this.api.deliveryOrders();
      for(const order of orders) {
        if(!order.buyer.startsWith('tg:'))continue;
        try {
        if(order.supplier_id && isManualOrder(order)){await this.notifyManual(order);continue;}
        let {parts}=await this.api.deliveryParts(order.id);
        if (!parts.length && order.supplier_id) {
          const prepared=await this.api.suppliers.prepare(order,(item,message)=>this.transport.text(this.config.adminId,
            renderMessage('ADMIN · SUPPLIER API',[`ID: ${item.id}`,message]),
            `supplier:${item.id}:${message}`,{buyer:item.buyer,orderId:item.id,role:'admin',kind:'relay',purpose:'transaction'}));
          if(prepared?.manual){await this.notifyManual(await this.api.order(order.id));continue;}
          ({parts}=await this.api.deliveryParts(order.id));
          if (!parts.length) continue;
        }
        if(!parts.length) {
          const {items}=await this.api.orderStock(order.id);
          if(items.length!==order.quantity)throw Error('Alokasi stok tidak lengkap.');
          await this.api.delivery(order.id,{mode:'prepare',parts:items.map((item,index)=>({
            waId:randomBytes(16).toString('hex'),
            payload:encryptStock(deliveryPayload(order,decryptStock(item.payload,this.config.dataKey),{part:`Barang ${index+1}/${items.length}`,footer:'Simpan rincian barang ini dengan aman. /chat untuk bantuan admin.'}),this.config.dataKey),
          }))});
          ({parts}=await this.api.deliveryParts(order.id));
        }
        for(const part of parts) {
          if(part.state==='pending')this.local.enqueue(`delivery:${order.id}:${part.part}`,order.buyer,{
            kind:'delivery',orderId:order.id,part:part.part,waId:part.wa_id,text:decryptStock(part.payload,this.config.dataKey),
          },'pending',part.wa_id);
          if(['sending','uncertain'].includes(part.state) || this.local.uncertainById(`delivery:${order.id}:${part.part}`))await this.transport.text(this.config.adminId,
            renderMessage('ADMIN · PENGIRIMAN BARANG',[`ID: ${order.id}\nBuyer: ${order.buyer.slice(3)}`,'Pengiriman barang belum dapat dipastikan. Periksa chat buyer sebelum menandai selesai atau memulai refund. Tidak ada kirim ulang otomatis.']),
            `delivery:${order.id}:${part.part}:uncertain`,{buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction'});
        }
        const result=await this.api.delivery(order.id,{mode:'finish'});
        if(result.completed) {
          const outcomes=await Promise.allSettled([
            async()=>{
              const testimonial=await this.testimonials.post(result.order);
              if(testimonial.status!=='disabled')await this.transport.text(this.config.adminId,renderMessage('ADMIN · AUTOTESTI',[`ID: ${order.id}`,testimonial.message]),`delivery:${order.id}:testimoni`);
            },
            async()=>{
              const context=this.transport.support ? {buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',audience:'buyer'} : null;
              await this.transport.text(order.buyer,renderMessage('MAZY STORE · PESANAN',[`ID: ${order.id}\nStatus: Selesai`,'Seluruh barang telah dikirim oleh bot. /chat untuk bantuan.']),`delivery:${order.id}:completed`,context);
            },
            async()=>{
              await this.transport.text(this.config.adminId,renderMessage('ADMIN · PESANAN',[`ID: ${order.id}\nStatus: Selesai`,'Penyerahan otomatis selesai.']),`delivery:${order.id}:admin-completed`,{buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction'});
            },
          ].map(run=>run()));
          if(outcomes.some(result=>result.status==='rejected'))throw Error('Pemberitahuan penyelesaian belum tersimpan.');

        }
        } catch {
          await this.transport.text(this.config.adminId,renderMessage('ADMIN · PENGIRIMAN BARANG',[
            `ID: ${order.id}`,'Penyerahan otomatis belum berhasil diperiksa. Periksa status order dan chat buyer; jangan mengirim stok pengganti sebelum hasil kiriman sebelumnya dipastikan.',
          ]),`delivery:${order.id}:failure`,{buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction'});
        }
      }
    } finally {this.running=false;}
  }
}
