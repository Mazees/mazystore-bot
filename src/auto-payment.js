import { AutoGoPay, matchesPaidWebhook } from './autogopay.js';
import { renderMessage } from './ui.js';

export class AutoPayment {
  constructor(api, transport, config, report = () => {}) {
    this.api=api; this.db=api.db; this.transport=transport; this.config=config;
    this.report=report; this.gateway=new AutoGoPay(config.autogopayKey); this.running=false;
  }
  sql(query,...args){return this.db.prepare(query).bind(...args);}
  async enabled(){return Boolean((await this.sql('SELECT enabled FROM payment_settings WHERE id=1').first())?.enabled);}
  async setEnabled(enabled){
    if(enabled && !this.config.autogopayKey)throw Error('Isi AUTOGOPAY_API_KEY di environment dahulu.');
    await this.sql('UPDATE payment_settings SET enabled=? WHERE id=1',enabled?1:0).run();
  }
  payment(id){return this.sql('SELECT * FROM autogopay_payments WHERE order_id=?',id).first();}
  async generate(order){
    if(order.payment_method!=='autogopay' || order.status!=='awaiting_payment')throw Error('Order tidak menunggu AutoGoPay.');
    const claim=await this.sql("INSERT OR IGNORE INTO autogopay_payments(order_id,amount,state) SELECT id,total,'generating' FROM orders WHERE id=? AND status='awaiting_payment' AND payment_method='autogopay'",order.id).run();
    if(claim.meta.changes){
      try{
        const p=await this.gateway.generate(order.total);
        await this.sql("UPDATE autogopay_payments SET transaction_id=?,provider_order_id=?,qr_string=?,expiry_time=?,state='pending' WHERE order_id=? AND state='generating'",p.transaction_id,p.order_id,p.qr_string,p.expiry_time||null,order.id).run();
      }catch{
        await this.transport.text(this.config.adminId,'AutoGoPay: QRIS belum dapat dipastikan untuk '+order.id+'. Periksa dashboard; jangan generate ulang.', 'autogopay:uncertain:'+order.id);
      }
    }
    const p=await this.payment(order.id);
    if(p?.state!=='pending' || !p.qr_string)throw Error('QRIS belum tersedia. Hubungi admin; jangan bayar QRIS lain.');
    return p;
  }
  async reconcile(p){
    if(!p?.transaction_id || p.state!=='pending')return;
    let data;
    try { data=await this.gateway.status(p.transaction_id); } catch(error) {
      this.report({event:'autogopay_status_failed',orderId:p.order_id,code:error.code || 'NETWORK',status:error.status || 0});
      return;
    }
    data=data?.transaction ?? data;
    // Fail closed if the provider does not identify this exact transaction and amount.
    const state=data.transaction_status ?? data.status;
    const transactionId=data.transaction_id ?? data.id;
    if(transactionId!==p.transaction_id || (data.order_id!==undefined && data.order_id!==p.provider_order_id) || (data.amount!==undefined && data.amount!==p.amount) || (data.currency!==undefined && data.currency!=='IDR') || (state==='settlement' && data.amount!==p.amount)) {
      this.report({event:'autogopay_status_mismatch',orderId:p.order_id,fields:Object.keys(data || {}),idMatches:transactionId===p.transaction_id,amountMatches:data.amount===p.amount});
      return;
    }
    if(!['settlement','expire','cancel'].includes(state))return;
    return this.applyVerified(p,state);
  }
  async webhook(payload, rawBody, signature){
    if(!this.gateway.verify(rawBody,signature))return false;
    const tx=payload?.transaction;
    if(payload?.event!=='transaction.received' || tx?.status!=='settlement')return true;
    if(typeof tx.id!=='string' || !tx.id)return true;
    const p=await this.sql('SELECT * FROM autogopay_payments WHERE transaction_id=?',tx.id).first();
    if(!matchesPaidWebhook(payload,p)){
      this.report({event:'autogopay_webhook_unmatched',matchedId:Boolean(p),orderId:p?.order_id});
      return true;
    }
    if(p.state==='pending')await this.applyVerified(p,'settlement');
    else if(p.state!=='settlement')this.report({event:'autogopay_late_payment',orderId:p.order_id,state:p.state});
    return true;
  }
  async applyVerified(p,state){
    const next=state==='settlement'?'processing':'cancelled';
    const key='autogopay:'+p.transaction_id+':'+state;
    const result=await this.db.batch([
      this.sql("UPDATE orders SET status=?,version=version+1,last_action_key=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='awaiting_payment' AND payment_method='autogopay' AND total=? AND EXISTS(SELECT 1 FROM autogopay_payments WHERE order_id=? AND state='pending' AND transaction_id=?)",next,key,p.order_id,p.amount,p.order_id,p.transaction_id),
      this.sql("UPDATE autogopay_payments SET state=? WHERE order_id=? AND state='pending' AND EXISTS(SELECT 1 FROM orders WHERE id=? AND last_action_key=?)",state,p.order_id,p.order_id,key),
      this.sql("INSERT OR IGNORE INTO order_actions(action_key,order_id,action,actor,reason) SELECT ?,? ,?,'admin','AutoGoPay verified' WHERE EXISTS(SELECT 1 FROM orders WHERE id=? AND last_action_key=?)",key,p.order_id,state==='settlement'?'approve':'cancel',p.order_id,key)
    ]);
    if(!result[0].meta.changes)return;
    const order=await this.api.order(p.order_id);
    if(state==='settlement' && order.delivery_mode==='auto')this.api.onDelivery?.();
    const message=renderMessage('MAZY STORE · PEMBAYARAN',[ 'ID: '+order.id, state==='settlement'?'Pembayaran terverifikasi. Pesanan diproses. /pesanan untuk melihat status.':'QRIS berakhir atau dibatalkan. Silakan buat pesanan baru.']);
    await this.transport.text(order.buyer,message,key+':buyer');
    await this.transport.text(this.config.adminId,message,key+':admin',{buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction'});
  }
  async cancel(order){
    const p=await this.payment(order.id);
    if(p?.state!=='pending')throw Error('Status QRIS belum pasti. Hubungi admin.');
    await this.gateway.cancel(p.transaction_id);
    await this.reconcile(p);
    return this.api.order(order.id);
  }
  async tick(){
    if(this.running || !this.config.autogopayKey)return;
    this.running=true;
    try{
      const {results}=await this.sql("SELECT * FROM autogopay_payments WHERE state='pending' ORDER BY created_at LIMIT 100").all();
      for(const p of results){try{await this.reconcile(p);}catch{/* Retry status only on next tick. */}}
    }finally{this.running=false;}
  }
}
