import { AutoGoPay, verifiedStatus } from './autogopay.js';
import { renderMessage } from './ui.js';
import { expiryReason, paymentDue } from './payment-deadline.js';
import { orderDetails } from './admin/render.js';

export class AutoPayment {
  constructor(api, transport, config, report = () => {}) {
    this.api=api; this.db=api.db; this.transport=transport; this.config=config;
    this.report=report; this.gateway=new AutoGoPay(config.autogopayKey); this.checks=new Map(); this.cancellations=new Map();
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
    const claim=await this.sql(`INSERT OR IGNORE INTO autogopay_payments(order_id,amount,state) SELECT id,total,'generating' FROM orders WHERE id=? AND status='awaiting_payment' AND payment_method='autogopay' AND cancel_requested=0 AND NOT (${paymentDue})`,order.id).run();
    if(claim.meta.changes){
      try{
        const p=await this.gateway.generate(order.total);
        await this.sql("UPDATE autogopay_payments SET transaction_id=?,provider_order_id=?,qr_string=?,expiry_time=?,state='pending' WHERE order_id=? AND state='generating'",p.transaction_id,p.order_id,p.qr_string,p.expiry_time||null,order.id).run();
      }catch(error){
        this.report({event:'autogopay_generate_uncertain',orderId:order.id,code:error.code || 'NETWORK',status:error.status || 0});
      }
    }
    const p=await this.payment(order.id);
    if(p?.state!=='pending' || !p.qr_string)throw Error('QRIS belum tersedia. Hubungi admin; jangan bayar QRIS lain.');
    return p;
  }
  async reconcile(p,action){
    if(!p?.transaction_id || p.state!=='pending')return 'unavailable';
    let data;
    try { data=await this.gateway.status(p.transaction_id); } catch(error) {
      this.report({event:'autogopay_status_failed',orderId:p.order_id,code:error.code || 'NETWORK',status:error.status || 0});
      return 'unavailable';
    }
    const state=verifiedStatus(data,p);
    if(!state){
      const d=data?.transaction ?? data;
      this.report({event:'autogopay_status_mismatch',orderId:p.order_id,fields:Object.keys(d || {}),idMatches:(d?.transaction_id ?? d?.id)===p.transaction_id,amountPresent:d?.amount!==undefined});
      return 'unavailable';
    }
    if(state==='pending')return 'pending';
    await this.applyVerified(p,state,action);
    return state;
  }
  async check(order){
    if(order.payment_method!=='autogopay' || order.status!=='awaiting_payment')return 'changed';
    const p=await this.payment(order.id);
    if(p?.state!=='pending')return 'unavailable';
    const now=Date.now(), last=this.checks.get(order.id);
    if(last && now-last<5000)return 'cooldown';
    if(this.checks.size>=1000)for(const [id,time] of this.checks)if(now-time>=5000)this.checks.delete(id);
    if(this.checks.size>=1000)return 'cooldown';
    this.checks.set(order.id,now);
    return this.reconcile(p);
  }
  async applyVerified(p,state,action){
    const next=state==='settlement'?'processing':'cancelled';
    const key='autogopay:'+p.transaction_id+':'+state;
    const expired=state==='expire' || (state==='cancel' && action?.action==='expire_payment');
    const auditAction=state==='settlement'?'approve':expired?'expire_payment':'cancel';
    const expiryAuditReason=action?.action==='expire_payment' ? action.reason || expiryReason : expiryReason;
    const reason=expired ? expiryAuditReason : state==='cancel' && action?.reason ? action.reason : 'AutoGoPay verified';
    const result=await this.db.batch([
      this.sql("UPDATE orders SET status=?,cancel_requested=0,version=version+1,last_action_key=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='awaiting_payment' AND payment_method='autogopay' AND total=? AND EXISTS(SELECT 1 FROM autogopay_payments WHERE order_id=? AND state='pending' AND transaction_id=?)",next,key,p.order_id,p.amount,p.order_id,p.transaction_id),
      this.sql("UPDATE autogopay_payments SET state=? WHERE order_id=? AND state='pending' AND EXISTS(SELECT 1 FROM orders WHERE id=? AND last_action_key=?)",state,p.order_id,p.order_id,key),
      this.sql("INSERT OR IGNORE INTO order_actions(action_key,order_id,action,actor,reason) SELECT ?,? ,?,'admin',? WHERE EXISTS(SELECT 1 FROM orders WHERE id=? AND last_action_key=?)",key,p.order_id,auditAction,reason,p.order_id,key)
    ]);
    if(!result[0].meta.changes)return this.applyAfterExpiry(p,state);
    if(state!=='settlement'){
      if(action?.background){
        const order=await this.api.order(p.order_id);
        await this.transport.text(order.buyer,renderMessage('MAZY STORE · PEMBAYARAN',[
          'ID: '+order.id,expired?'QRIS kedaluwarsa dan pesanan ditutup.':'Pembatalan QRIS terkonfirmasi. Pesanan dibatalkan.',
          'Buka /menu untuk membuat pesanan baru. Jika dana sudah terpotong, hubungi admin lewat /chat.',
        ]),key+':buyer',{buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction',audience:'buyer'});
      }
      return;
    }
    const order=await this.api.order(p.order_id);
    if(order.delivery_mode==='auto' || order.supplier_id)this.api.onDelivery?.();
    const context={buyer:order.buyer,orderId:order.id,role:'admin',kind:'relay',purpose:'transaction'};
    const paid=renderMessage('MAZY STORE · PEMBAYARAN BERHASIL',[orderDetails(order),'Pembayaran QRIS terverifikasi oleh AutoGoPay.']);
    await this.transport.text(this.config.adminId,paid,key+':admin',{...context,audience:'admin'});
    // The expiry worker queues expiry notices. Other buyer cards are rendered by the interactive handler.
    if(action?.action==='expire_payment' || action?.background){
      const message=renderMessage('MAZY STORE · PEMBAYARAN',['ID: '+order.id,'Pembayaran terverifikasi. Pesanan diproses. /pesanan untuk melihat status.']);
      await this.transport.text(order.buyer,message,key+':buyer',{...context,audience:'buyer'});
    }
  }
  async applyAfterExpiry(p,state){
    const pendingExpired=`FROM autogopay_payments p JOIN orders o ON o.id=p.order_id
      WHERE p.order_id=? AND p.transaction_id=? AND p.state='pending' AND o.total=p.amount
        AND o.status='cancelled' AND o.last_action_key='payment-expired:'||o.id`;
    await this.db.batch([
      ...(state==='settlement' ? [this.sql(`INSERT OR IGNORE INTO order_actions(action_key,order_id,action,actor,reason)
        SELECT ?,p.order_id,'late_settlement','bot','Pembayaran terverifikasi setelah pesanan ditutup.' ${pendingExpired}`,
      'autogopay:late:'+p.transaction_id,p.order_id,p.transaction_id)] : []),
      this.sql(`UPDATE autogopay_payments SET state=? WHERE order_id=? AND EXISTS(SELECT 1 ${pendingExpired})`,state,p.order_id,p.order_id,p.transaction_id),
    ]);
  }
  async expire(order,action){
    const p=await this.payment(order.id);
    if(p?.state==='pending'){
      const state=await this.reconcile(p,action);
      if(state!=='pending' && state!=='unavailable')return this.api.order(order.id);
    }
    try { return await this.api.action(order.id,action); }
    catch(error) { if(error.status!==409)throw error; return this.api.order(order.id); }
  }
  cancel(order,action){
    if (this.cancellations.has(order.id)) return this.cancellations.get(order.id);
    const task=this.cancelPending(order,action).finally(()=>this.cancellations.delete(order.id));
    this.cancellations.set(order.id,task);
    return task;
  }
  async cancelPending(order,action){
    if(order.payment_method!=='autogopay' || order.status!=='awaiting_payment')return this.api.order(order.id);
    if(action.actor!=='admin' && action.actor!==order.buyer) throw Object.assign(new Error('Bukan pemilik pesanan.'),{status:403});
    if(!order.cancel_requested){
      const saved=await this.sql(`UPDATE orders SET cancel_requested=1,version=version+1
        WHERE id=? AND buyer=? AND version=? AND status='awaiting_payment' AND payment_method='autogopay' AND cancel_requested=0`,
      order.id,order.buyer,action.expectedVersion ?? order.version).run();
      if(!saved.meta.changes)return this.api.order(order.id);
    }
    const current=await this.api.order(order.id);
    if(current.status!=='awaiting_payment' || !current.cancel_requested)return current;
    const p=await this.payment(current.id);
    if(!p)return this.api.action(current.id,{...action,expectedVersion:current.version});
    if(p.state!=='pending')return current;
    await this.reconcileCancellation(p,action);
    return this.api.order(current.id);
  }
  async reconcileCancellation(p,action){
    const state=await this.reconcile(p,action);
    if(state==='pending' || state==='unavailable'){
      let response;
      try {
        response=await this.gateway.cancel(p.transaction_id);
      } catch(error) {
        this.report({event:'autogopay_cancel_failed',orderId:p.order_id,code:error.code || 'NETWORK',status:error.status || 0});
      }
      const terminal=verifiedStatus(response,p);
      if(terminal && terminal!=='pending')await this.applyVerified(p,terminal,action);
      else await this.reconcile(p,action);
    }
  }
}
